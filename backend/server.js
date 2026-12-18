const express = require('express');
const cors = require('cors');
const { openDb } = require('./dbSetup');
const { readAttachments, AttachmentError } = require('./attachments');
const { askCouncilor, AI_MEMBERS } = require('./councilors');

const PORT = Number(process.env.PORT) || 3001;
const MEMBERS = ['Roman', 'codex', 'gemix', 'claude'];
const HISTORY_LIMIT = 40;
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set(['http://localhost:3000', 'http://127.0.0.1:3000']);

async function createApp({ db, ask = askCouncilor }) {
  const app = express();
  const busy = new Set();

  // Only this Mac's own chat page may use the API. This stops other websites
  // open in the browser from reading chats or triggering paid model calls.
  app.use((req, res, next) => {
    const { host, origin } = req.headers;
    if (!ALLOWED_HOSTS.has(host) || (origin && !ALLOWED_ORIGINS.has(origin))) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (req.method === 'POST' && !req.is('application/json')) {
      return res.status(415).json({ error: 'Send JSON' });
    }
    return next();
  });
  app.use(cors({ origin: [...ALLOWED_ORIGINS] }));
  // Only new messages may be large, because they can carry files.
  const small = express.json({ limit: '100kb' });
  const large = express.json({ limit: '45mb' });
  app.use((req, res, next) => (req.path === '/api/messages' ? large : small)(req, res, next));

  const route = (handler) => (req, res, next) => handler(req, res).catch(next);

  async function listMessages() {
    const messages = await db.all('SELECT * FROM messages ORDER BY id');
    const reactions = await db.all('SELECT * FROM reactions ORDER BY member');
    const files = await db.all('SELECT message_id, name, truncated, length(text) AS chars FROM attachments ORDER BY id');
    return messages.map((m) => ({
      ...m,
      files: files.filter((f) => f.message_id === m.id),
      likes: reactions.filter((r) => r.message_id === m.id && r.value === 1).map((r) => r.member),
      dislikes: reactions.filter((r) => r.message_id === m.id && r.value === -1).map((r) => r.member),
    }));
  }

  app.get('/api/messages', route(async (req, res) => {
    res.json({ messages: await listMessages(), busy: [...busy] });
  }));

  app.post('/api/messages', route(async (req, res) => {
    const { author, body = '', files = [] } = req.body || {};
    if (!MEMBERS.includes(author)) return res.status(422).json({ error: 'Unknown member' });
    const hasFiles = Array.isArray(files) && files.length > 0;
    if (hasFiles && author !== 'Roman') return res.status(422).json({ error: 'Only Roman can attach files' });
    if (typeof body !== 'string' || (!body.trim() && !hasFiles) || body.length > 20_000) {
      return res.status(422).json({ error: 'Message must be 1 to 20,000 characters' });
    }
    let attached;
    try {
      attached = await readAttachments(files);
    } catch (err) {
      if (err instanceof AttachmentError) return res.status(422).json({ error: err.message });
      throw err;
    }
    const { id } = await db.run(
      "INSERT INTO messages (author, body, source) VALUES (?, ?, 'typed')",
      [author, body.trim() || '(shared a file)']
    );
    for (const f of attached) {
      await db.run(
        'INSERT INTO attachments (message_id, name, text, truncated) VALUES (?, ?, ?, ?)',
        [id, f.name, f.text, f.truncated]
      );
    }
    return res.status(201).json({ id });
  }));

  app.post('/api/ai/:member', route(async (req, res) => {
    const { member } = req.params;
    if (!AI_MEMBERS.includes(member)) return res.status(404).json({ error: 'Unknown councilor' });
    if (busy.has(member)) return res.status(409).json({ error: `${member} is already replying` });
    busy.add(member);
    try {
      // upTo limits what the councilor sees, so parallel replies stay independent.
      const upTo = Number.isInteger(req.body?.upTo) ? req.body.upTo : Number.MAX_SAFE_INTEGER;
      const history = (
        await db.all('SELECT * FROM messages WHERE id <= ? ORDER BY id DESC LIMIT ?', [upTo, HISTORY_LIMIT])
      ).reverse();
      if (!history.length) return res.status(422).json({ error: 'Type a message first' });
      const files = await db.all('SELECT * FROM attachments WHERE message_id BETWEEN ? AND ? ORDER BY id', [
        history[0].id, history[history.length - 1].id,
      ]);
      for (const m of history) m.files = files.filter((f) => f.message_id === m.id);
      let reply;
      const discuss = req.body?.discuss === true;
      const optional = req.body?.optional === true;
      try {
        reply = await ask(member, history, { discuss, optional });
      } catch (err) {
        return res.status(502).json({ error: err.message });
      }
      // A councilor with nothing to add says PASS, which is not posted.
      if ((discuss || optional) && /^\W*pass\W*$/i.test(reply)) return res.json({ passed: true });
      const { id } = await db.run(
        "INSERT INTO messages (author, body, source) VALUES (?, ?, 'cli')",
        [member, reply]
      );
      return res.status(201).json({ id });
    } finally {
      busy.delete(member);
    }
  }));

  // value: 1 = like, -1 = dislike, 0 = remove this member's reaction.
  app.post('/api/messages/:id/reaction', route(async (req, res) => {
    const id = Number(req.params.id);
    const { member, value } = req.body || {};
    if (!MEMBERS.includes(member) || ![1, -1, 0].includes(value)) {
      return res.status(422).json({ error: 'Invalid reaction' });
    }
    const found = await db.all('SELECT id FROM messages WHERE id = ?', [id]);
    if (!found.length) return res.status(404).json({ error: 'No such message' });
    if (value === 0) {
      await db.run('DELETE FROM reactions WHERE message_id = ? AND member = ?', [id, member]);
    } else {
      await db.run(
        `INSERT INTO reactions (message_id, member, value) VALUES (?, ?, ?)
         ON CONFLICT (message_id, member) DO UPDATE SET value = excluded.value`,
        [id, member, value]
      );
    }
    return res.json({ ok: true });
  }));

  app.use((err, req, res, next) => {
    console.error(err.message);
    res.status(err.status || 500).json({ error: 'Request failed' });
  });

  return app;
}

module.exports = { createApp };

if (require.main === module) {
  openDb()
    .then((db) => createApp({ db }))
    .then((app) => app.listen(PORT, '127.0.0.1', (err) => {
      if (err) throw err;
      console.log(`Council backend on http://127.0.0.1:${PORT}`);
    }))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
