const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');

// Local settings, such as which folders to use. Paths in it start at the project folder.
if (require.main === module && fs.existsSync(path.join(__dirname, '..', '.env'))) {
  process.chdir(path.join(__dirname, '..'));
  process.loadEnvFile('.env');
}

const { openDb, messageTable, messageTableSchema } = require('./dbSetup');
const { readAttachments, AttachmentError } = require('./attachments');
const { askCouncilor, askSummary, AI_MEMBERS, MODELS } = require('./councilors');
const workspace = require('./workspace');
const { readShared } = require('./shared');
const { compact, summarizeOld } = require('./memory');

const PORT = Number(process.env.PORT) || 3001;
const MEMBERS = ['Roman', 'codex', 'gemix', 'claude'];
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set(['http://localhost:3000', 'http://127.0.0.1:3000']);

function splitReactions(reply) {
  const lines = reply.trim().split('\n');
  const votes = [];
  const voteIn = (line) => /^(LIKE|DISLIKE) #(\d+)$/i.exec(line.trim());
  const take = (vote) => vote && votes.push([Number(vote[2]), vote[1].toUpperCase() === 'LIKE' ? 1 : -1]);
  // Models sometimes lead with their reaction, so both ends are read. The last one wins.
  while (lines.length && (voteIn(lines[0]) || !lines[0].trim())) take(voteIn(lines.shift()));
  const tail = [];
  while (lines.length && (voteIn(lines[lines.length - 1]) || !lines[lines.length - 1].trim())) tail.unshift(lines.pop());
  tail.forEach((line) => take(voteIn(line)));
  return { body: lines.join('\n').trim(), votes };
}

// summarize is left out by default, so nothing is summarized unless it is given.
async function createApp({ db, ask = askCouncilor, summarize, sharedRoot = process.env.COUNCIL_SHARED }) {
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

  // Runs in the background; replies never wait for it.
  const tidy = (conversation) => summarize && summarizeOld(db, messageTable(conversation), conversation, summarize);
  db.all('SELECT id FROM conversations').then(async (rows) => {
    for (const { id } of rows) await tidy(id);
  }).catch((err) => console.error(err.message));

  const route = (handler) => (req, res, next) => handler(req, res).catch(next);

  async function setReaction(id, member, value) {
    if (value === 0) {
      await db.run('DELETE FROM reactions WHERE message_id = ? AND member = ?', [id, member]);
    } else {
      await db.run(
        `INSERT INTO reactions (message_id, member, value) VALUES (?, ?, ?)
         ON CONFLICT (message_id, member) DO UPDATE SET value = excluded.value`,
        [id, member, value]
      );
    }
  }

  // The conversation a request names, or the newest one when it names none.
  async function conversationId(value) {
    const [row] = value === undefined
      ? await db.all('SELECT id FROM conversations ORDER BY id DESC LIMIT 1')
      : await db.all('SELECT id FROM conversations WHERE id = ?', [Number(value)]);
    return row?.id;
  }

  // Takes a shared id, then writes the message into its conversation's table.
  async function addMessage(conversation, author, body, source) {
    const { id } = await db.run('INSERT INTO message_ids (conversation_id) VALUES (?)', [conversation]);
    await db.run(`INSERT INTO ${messageTable(conversation)} (id, author, body, source) VALUES (?, ?, ?, ?)`,
      [id, author, body, source]);
    return id;
  }

  async function listMessages(conversation) {
    const messages = await db.all(`SELECT * FROM ${messageTable(conversation)} ORDER BY id`);
    const reactions = await db.all('SELECT * FROM reactions ORDER BY member');
    const files = await db.all('SELECT id, message_id, name, truncated, mime, length(text) AS chars FROM attachments ORDER BY id');
    return messages.map((m) => ({
      ...m,
      files: files.filter((f) => f.message_id === m.id),
      likes: reactions.filter((r) => r.message_id === m.id && r.value === 1).map((r) => r.member),
      dislikes: reactions.filter((r) => r.message_id === m.id && r.value === -1).map((r) => r.member),
    }));
  }

  app.get('/api/models', (req, res) => res.json({ models: MODELS }));

  app.get('/api/conversations', route(async (req, res) => {
    res.json({ conversations: await db.all('SELECT * FROM conversations ORDER BY id DESC') });
  }));

  app.post('/api/conversations', route(async (req, res) => {
    const { id } = await db.run("INSERT INTO conversations (title) VALUES ('New chat')");
    await db.exec(messageTableSchema(id));
    res.status(201).json({ id });
  }));

  app.post('/api/conversations/:id', route(async (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.replace(/\s+/g, ' ').trim() : '';
    if (!title || title.length > 60) return res.status(422).json({ error: 'A name must be 1 to 60 characters' });
    const { changes } = await db.run('UPDATE conversations SET title = ? WHERE id = ?', [title, Number(req.params.id)]);
    if (!changes) return res.status(404).json({ error: 'No such conversation' });
    return res.json({ ok: true });
  }));

  // A file from a chat's folder. The sandbox stops a saved page from acting as
  // this server, so it cannot read chats or call the models.
  app.get('/api/files/:conversation/:name', route(async (req, res) => {
    const file = workspace.findFile(req.params.conversation, req.params.name);
    if (!file) return res.status(404).json({ error: 'No such file' });
    const types = { '.html': 'text/html', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
    res.set({
      'Content-Type': types[path.extname(file).toLowerCase()] || 'text/plain; charset=utf-8',
      'Content-Security-Policy': 'sandbox allow-scripts',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.send(fs.readFileSync(file));
  }));

  app.get('/api/messages', route(async (req, res) => {
    const conversation = await conversationId(req.query.conversation);
    if (!conversation) return res.status(404).json({ error: 'No such conversation' });
    return res.json({
      messages: await listMessages(conversation),
      // Only this chat's councilors, so another chat's replies do not show here.
      busy: AI_MEMBERS.filter((m) => busy.has(`${conversation}:${m}`)),
      folder: workspace.folderFor(conversation),
      files: workspace.listFiles(conversation).map((f) => f.name),
    });
  }));

  app.get('/api/attachments/:id/image', route(async (req, res) => {
    const [image] = await db.all('SELECT mime, data FROM attachments WHERE id = ? AND mime IS NOT NULL', [Number(req.params.id)]);
    if (!image) return res.status(404).json({ error: 'No such image' });
    res.set({ 'Content-Type': image.mime, 'X-Content-Type-Options': 'nosniff' });
    return res.send(image.data);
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
    const conversation = await conversationId(req.body.conversation);
    if (!conversation) return res.status(404).json({ error: 'No such conversation' });
    const id = await addMessage(conversation, author, body.trim() || '(shared a file)', 'typed');
    // An unnamed conversation takes its title from its first message.
    const title = (body.trim() || attached[0].name).replace(/\s+/g, ' ').slice(0, 40);
    await db.run("UPDATE conversations SET title = ? WHERE id = ? AND title = 'New chat'", [title, conversation]);
    for (const f of attached) {
      await db.run(
        'INSERT INTO attachments (message_id, name, text, truncated, mime, data) VALUES (?, ?, ?, ?, ?, ?)',
        [id, f.name, f.text, f.truncated, f.mime || null, f.data || null]
      );
    }
    return res.status(201).json({ id });
  }));

  app.post('/api/ai/:member', route(async (req, res) => {
    const { member } = req.params;
    if (!AI_MEMBERS.includes(member)) return res.status(404).json({ error: 'Unknown councilor' });
    // Only listed names reach the command line.
    const model = req.body?.model || undefined;
    if (model && !MODELS[member].includes(model)) return res.status(422).json({ error: `Unknown model for ${member}` });
    // Bound to one conversation, so a councilor never reads another chat.
    const conversation = await conversationId(req.body?.conversation);
    if (!conversation) return res.status(404).json({ error: 'No such conversation' });
    const key = `${conversation}:${member}`;
    if (busy.has(key)) return res.status(409).json({ error: `${member} is already replying` });
    busy.add(key);
    try {
      // upTo limits what the councilor sees, so parallel replies stay independent.
      const upTo = Number.isInteger(req.body?.upTo) ? req.body.upTo : Number.MAX_SAFE_INTEGER;
      const history = (
        await db.all(`SELECT * FROM ${messageTable(conversation)} WHERE id <= ? ORDER BY id`, [upTo])
      );
      if (!history.length) return res.status(422).json({ error: 'Type a message first' });
      const files = await db.all('SELECT * FROM attachments WHERE message_id BETWEEN ? AND ? ORDER BY id', [
        history[0].id, history[history.length - 1].id,
      ]);
      const reactions = await db.all('SELECT * FROM reactions WHERE message_id BETWEEN ? AND ? ORDER BY member', [
        history[0].id, history[history.length - 1].id,
      ]);
      for (const m of history) {
        m.files = files.filter((f) => f.message_id === m.id);
        m.likes = reactions.filter((r) => r.message_id === m.id && r.value === 1).map((r) => r.member);
        m.dislikes = reactions.filter((r) => r.message_id === m.id && r.value === -1).map((r) => r.member);
      }
      let reply;
      const discuss = req.body?.discuss === true;
      const optional = req.body?.optional === true;
      try {
        const summaries = await db.all('SELECT * FROM summaries WHERE conversation_id = ? ORDER BY from_id', [conversation]);
        const sent = compact(history, summaries);
        let shared;
        if (sharedRoot) {
          // What Roman last asked and the latest replies decide which files are sent.
          const romans = history.filter((m) => m.author === 'Roman').slice(-2);
          shared = await readShared({
            root: path.resolve(sharedRoot),
            exclude: [path.resolve(workspace.FILES_ROOT)], // each chat's own files stay its own
            query: [...romans, ...history.slice(-2)].map((m) => m.body).join('\n'),
          });
          // Images asked for by name travel with Roman's latest message.
          const asked = sent.history.findLastIndex((m) => m.author === 'Roman');
          if (asked >= 0 && shared.images.length) {
            const m = sent.history[asked];
            sent.history = sent.history.with(asked, { ...m, files: [...(m.files || []), ...shared.images] });
          }
        }
        reply = await ask(member, sent.history, {
          discuss, optional, model, summary: sent.summary, workspace: await workspace.readWorkspace(conversation), shared,
        });
      } catch (err) {
        return res.status(502).json({ error: err.message });
      }
      // Reaction lines at the end of a reply are recorded and left out of the message.
      // File blocks are saved last, after reactions, which must not be read out of a file.
      const blocks = [];
      const held = reply.replace(/^[ \t]*<<<[ \t]*WRITE[\s\S]*?^[ \t]*WRITE[ \t]*>{2,}[ \t]*$/gm, (block) => `\u0000${blocks.push(block) - 1}`);
      const split = splitReactions(held);
      const { votes } = split;
      const body = workspace.saveBlocks(conversation, split.body.replace(/\u0000(\d+)/g, (m, i) => blocks[i]));
      for (const [id, value] of votes) {
        if (history.some((m) => m.id === id && m.author !== member)) await setReaction(id, member, value);
      }
      // A councilor with nothing to add says PASS, which is not posted.
      if (!body || ((discuss || optional) && /^\W*pass\W*$/i.test(body))) return res.json({ passed: true });
      const id = await addMessage(conversation, member, body, 'cli');
      tidy(conversation);
      return res.status(201).json({ id });
    } finally {
      busy.delete(key);
    }
  }));

  // value: 1 = like, -1 = dislike, 0 = remove this member's reaction.
  app.post('/api/messages/:id/reaction', route(async (req, res) => {
    const id = Number(req.params.id);
    const { member, value } = req.body || {};
    if (!MEMBERS.includes(member) || ![1, -1, 0].includes(value)) {
      return res.status(422).json({ error: 'Invalid reaction' });
    }
    const found = await db.all('SELECT id FROM message_ids WHERE id = ?', [id]);
    if (!found.length) return res.status(404).json({ error: 'No such message' });
    await setReaction(id, member, value);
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
    .then((db) => createApp({ db, summarize: askSummary }))
    .then((app) => app.listen(PORT, '127.0.0.1', (err) => {
      if (err) throw err;
      console.log(`Council backend on http://127.0.0.1:${PORT}`);
    }))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
