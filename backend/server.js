const express = require('express');
const cors = require('cors');
const { openDb } = require('./dbSetup');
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
  app.use(express.json({ limit: '100kb' }));

  const route = (handler) => (req, res, next) => handler(req, res).catch(next);

  async function listMessages() {
    const messages = await db.all('SELECT * FROM messages ORDER BY id');
    const reactions = await db.all('SELECT * FROM reactions ORDER BY member');
    return messages.map((m) => ({
      ...m,
      likes: reactions.filter((r) => r.message_id === m.id && r.value === 1).map((r) => r.member),
      dislikes: reactions.filter((r) => r.message_id === m.id && r.value === -1).map((r) => r.member),
    }));
  }

  app.get('/api/messages', route(async (req, res) => {
    res.json({ messages: await listMessages(), busy: [...busy] });
  }));

  app.post('/api/messages', route(async (req, res) => {
    const { author, body } = req.body || {};
    if (!MEMBERS.includes(author)) return res.status(422).json({ error: 'Unknown member' });
    if (typeof body !== 'string' || !body.trim() || body.length > 20_000) {
      return res.status(422).json({ error: 'Message must be 1 to 20,000 characters' });
    }
    const { id } = await db.run(
      "INSERT INTO messages (author, body, source) VALUES (?, ?, 'typed')",
      [author, body.trim()]
    );
    return res.status(201).json({ id });
  }));

  app.post('/api/ai/:member', route(async (req, res) => {
    const { member } = req.params;
    if (!AI_MEMBERS.includes(member)) return res.status(404).json({ error: 'Unknown councilor' });
    if (busy.has(member)) return res.status(409).json({ error: `${member} is already replying` });
    busy.add(member);
    try {
      const history = (await db.all('SELECT * FROM messages ORDER BY id DESC LIMIT ?', [HISTORY_LIMIT])).reverse();
      if (!history.length) return res.status(422).json({ error: 'Type a message first' });
      let reply;
      try {
        reply = await ask(member, history);
      } catch (err) {
        return res.status(502).json({ error: err.message });
      }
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
