const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { COUNCILORS, askCouncilor, buildPrompt } = require('./councilors');
const { openDb } = require('./dbSetup');
const { createApp } = require('./server');

function call(port, method, path, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1', port, method, path,
        headers: { host: 'localhost:3001', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      },
      (res) => {
        let data = '';
        res.on('data', (d) => { data += d; });
        res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
      }
    );
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

test('messages, reactions, AI replies and access checks', async (t) => {
  const db = await openDb(':memory:');
  let seen;
  const ask = async (member, history, { discuss, optional }) => {
    if ((discuss || optional) && member === 'claude') return 'PASS.';
    seen = history.map((m) => m.author);
    if (member === 'codex') throw new Error('codex failed');
    return `reply from ${member}`;
  };
  const app = await createApp({ db, ask });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const { port } = server.address();
  t.after(async () => { server.close(); await db.close(); });

  assert.equal((await call(port, 'POST', '/api/ai/claude', { body: {} })).status, 422);
  const sent = await call(port, 'POST', '/api/messages', { body: { author: 'Roman', body: 'hello' } });
  assert.equal(sent.status, 201);
  assert.equal((await call(port, 'POST', '/api/ai/claude', { body: {} })).status, 201);
  assert.equal((await call(port, 'POST', '/api/ai/codex', { body: {} })).status, 502);

  await call(port, 'POST', '/api/ai/gemix', { body: { upTo: sent.body.id } });
  assert.deepEqual(seen, ['Roman']); // claude's earlier reply is hidden

  const passed = await call(port, 'POST', '/api/ai/claude', { body: { discuss: true } });
  assert.deepEqual(passed.body, { passed: true }); // nothing is posted

  const skipped = await call(port, 'POST', '/api/ai/claude', { body: { optional: true } });
  assert.deepEqual(skipped.body, { passed: true });

  const react = (member, value) =>
    call(port, 'POST', `/api/messages/${sent.body.id}/reaction`, { body: { member, value } });
  await react('claude', 1);
  await react('gemix', 1);
  await react('gemix', -1); // changing a reaction replaces it

  const { messages } = (await call(port, 'GET', '/api/messages')).body;
  assert.deepEqual(messages.map((m) => [m.author, m.source]), [['Roman', 'typed'], ['claude', 'cli'], ['gemix', 'cli']]);
  assert.deepEqual(messages[0].likes, ['claude']);
  assert.deepEqual(messages[0].dislikes, ['gemix']);

  assert.equal((await call(port, 'POST', '/api/messages', { body: { author: 'x', body: 'y' } })).status, 422);
  assert.equal((await call(port, 'GET', '/api/messages', { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call(port, 'GET', '/api/messages', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call(port, 'POST', '/api/ai/claude')).status, 415);
});

test('councilors see reactions and can add their own', async (t) => {
  const db = await openDb(':memory:');
  let seen;
  let reply;
  const app = await createApp({ db, ask: async (member, history) => { seen = history; return reply; } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const { port } = server.address();
  t.after(async () => { server.close(); await db.close(); });
  const list = async () => (await call(port, 'GET', '/api/messages')).body.messages;

  const { id } = (await call(port, 'POST', '/api/messages', { body: { author: 'Roman', body: 'hi' } })).body;
  reply = `I agree.\nLIKE #${id}\nLIKE #999`;
  await call(port, 'POST', '/api/ai/codex', { body: {} });
  let messages = await list();
  assert.equal(messages[1].body, 'I agree.');
  assert.deepEqual(messages[0].likes, ['codex']);

  reply = `PASS\nDISLIKE #${messages[1].id}`;
  const passed = await call(port, 'POST', '/api/ai/gemix', { body: { discuss: true } });
  assert.deepEqual(passed.body, { passed: true });
  assert.match(buildPrompt('gemix', seen), /Roman \(liked by codex\): hi/);
  messages = await list();
  assert.deepEqual(messages[1].dislikes, ['gemix']);

  reply = `LIKE #${messages[1].id}`; // own message: ignored, and nothing is posted
  await call(port, 'POST', '/api/ai/codex', { body: {} });
  messages = await list();
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[1].likes, []);
});

test('images are stored, served and given to the councilor', async (t) => {
  const db = await openDb(':memory:');
  let seen;
  const app = await createApp({ db, ask: async (member, history) => { seen = history; return 'ok'; } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const { port } = server.address();
  t.after(async () => { server.close(); await db.close(); });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpUXwAAAABJRU5ErkJggg==', 'base64');
  const send = (name, data) => call(port, 'POST', '/api/messages', {
    body: { author: 'Roman', body: '', files: [{ name, data: data.toString('base64') }] },
  });

  assert.equal((await send('shot.png', png)).status, 201);
  assert.equal((await send('fake.png', Buffer.from('not an image'))).status, 422);
  const [file] = (await call(port, 'GET', '/api/messages')).body.messages[0].files;
  assert.equal(file.mime, 'image/png');
  const served = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: `/api/attachments/${file.id}/image`, headers: { host: 'localhost:3001' } }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ type: res.headers['content-type'], data: Buffer.concat(chunks) }));
    });
  });
  assert.equal(served.type, 'image/png');
  assert.deepEqual(served.data, png);
  await call(port, 'POST', '/api/ai/claude', { body: {} });
  assert.deepEqual(seen[0].files[0].data, png);
  assert.match(buildPrompt('claude', seen), /<<< IMAGE shot.png: attached image 1 >>>/);
});

test('conversations keep their messages apart', async (t) => {
  const db = await openDb(':memory:');
  let seen;
  const app = await createApp({ db, ask: async (member, history) => { seen = history.map((m) => m.body); return 'ok'; } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const { port } = server.address();
  t.after(async () => { server.close(); await db.close(); });
  const post = (path, body) => call(port, 'POST', path, { body });
  const bodies = async (id) => (await call(port, 'GET', `/api/messages?conversation=${id}`)).body.messages.map((m) => m.body);

  await post('/api/messages', { author: 'Roman', body: 'about stocks', conversation: 1 });
  const { id } = (await post('/api/conversations', {})).body;
  await post('/api/messages', { author: 'Roman', body: 'about dinner', conversation: id });
  await post('/api/ai/claude', { conversation: 1 });
  assert.deepEqual(seen, ['about stocks']);
  assert.deepEqual(await bodies(1), ['about stocks', 'ok']);
  assert.deepEqual(await bodies(id), ['about dinner']);
  const { conversations } = (await call(port, 'GET', '/api/conversations')).body;
  assert.deepEqual(conversations.map((c) => c.title), ['about dinner', 'about stocks']);
  assert.equal((await post('/api/messages', { author: 'Roman', body: 'x', conversation: 999 })).status, 404);

  assert.equal((await post(`/api/conversations/${id}`, { title: '  Dinner   plans ' })).status, 200);
  assert.equal((await post(`/api/conversations/${id}`, { title: '   ' })).status, 422);
  assert.equal((await post('/api/conversations/999', { title: 'x' })).status, 404);
  assert.equal((await call(port, 'GET', '/api/conversations')).body.conversations[0].title, 'Dinner plans');
});

test('an old single-table database is moved without losing anything', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-old-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'old.db');
  const sqlite3 = require('sqlite3');
  await new Promise((resolve, reject) => {
    const old = new sqlite3.Database(file);
    old.exec(`
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT NOT NULL, body TEXT NOT NULL,
        source TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT 'then');
      CREATE TABLE reactions (message_id INTEGER NOT NULL REFERENCES messages(id), member TEXT NOT NULL,
        value INTEGER NOT NULL, PRIMARY KEY (message_id, member));
      CREATE TABLE attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER NOT NULL REFERENCES messages(id),
        name TEXT NOT NULL, text TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0);
      INSERT INTO messages (id, author, body, source) VALUES (7, 'Roman', 'old question', 'typed');
      INSERT INTO reactions VALUES (7, 'codex', 1);
      INSERT INTO attachments (message_id, name, text) VALUES (7, 'n.txt', 'note');`,
    (e) => (e ? reject(e) : old.close(resolve)));
  });

  await (await openDb(file)).close();
  const db = await openDb(file); // opening again changes nothing
  t.after(() => db.close());
  assert.deepEqual(await db.all('SELECT id, author, body FROM messages_1'), [{ id: 7, author: 'Roman', body: 'old question' }]);
  assert.deepEqual(await db.all('SELECT member FROM reactions'), [{ member: 'codex' }]);
  assert.deepEqual(await db.all('SELECT name, text FROM attachments'), [{ name: 'n.txt', text: 'note' }]);
  assert.equal((await db.run('INSERT INTO message_ids (conversation_id) VALUES (1)')).id, 8);
});

test('attached files reach the councilor as text', async (t) => {
  const db = await openDb(':memory:');
  let seen;
  const app = await createApp({ db, ask: async (member, history) => { seen = history; return 'ok'; } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const { port } = server.address();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-test-'));
  t.after(async () => { server.close(); await db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const csv = path.join(dir, 'sales data.csv');
  fs.writeFileSync(csv, 'region,total\nwest,42\n');
  fs.writeFileSync(path.join(dir, 'secret.env'), 'KEY=1');
  fs.symlinkSync(path.join(dir, 'secret.env'), path.join(dir, 'link.csv'));
  const send = (files, author = 'Roman') => call(port, 'POST', '/api/messages', { body: { author, body: '', files } });

  assert.equal((await send([{ path: `'${csv}'` }, { name: 'n.txt', data: Buffer.from('note').toString('base64') }])).status, 201);
  await call(port, 'POST', '/api/ai/claude', { body: {} });
  assert.deepEqual(seen[0].files.map((f) => [f.name, f.text]), [['sales data.csv', 'region,total\nwest,42'], ['n.txt', 'note']]);
  assert.match(buildPrompt('claude', seen), /<<< FILE sales data.csv >>>\nregion,total/);

  for (const bad of [path.join(dir, 'secret.env'), path.join(dir, 'link.csv'), path.join(dir, 'missing.csv'), 'relative.csv']) {
    assert.equal((await send([{ path: bad }])).status, 422, bad);
  }
  assert.equal((await send([{ path: csv }], 'claude')).status, 422);
});

test('each councilor is started with web tools and nothing that touches this computer', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const value = (args, flag) => args[args.indexOf(flag) + 1];

  const claude = COUNCILORS.claude('hi', dir, []).args;
  assert.equal(value(claude, '--tools'), 'WebSearch,WebFetch');
  assert.equal(value(claude, '--allowedTools'), 'WebSearch,WebFetch');
  assert.match(value(claude, '--disallowedTools'), /localhost.*127\.0\.0\.1/);

  const codex = COUNCILORS.codex('hi', dir, []).args;
  assert.ok(codex.includes('web_search="live"'));
  assert.equal(value(codex, '--sandbox'), 'read-only');
  assert.ok(codex.includes('shell_tool'));

  assert.ok(COUNCILORS.gemix('hi', dir, []).args.includes('--web'));
});

test('a shared URL reaches a councilor and the reply comes back into the chat', async (t) => {
  // Stand-ins for the three command-line tools, so no model is called. Each one
  // "opens" the URL it was given and reports it the way that tool reports replies.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'council-bin-'));
  const script = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const name = require('path').basename(process.argv[1]);
const prompt = name === 'gemini' ? args.at(-1) : fs.readFileSync(0, 'utf8');
const url = prompt.match(/https:\\/\\/example\\.com\\/[a-z]+/)?.[0];
const reply = name + ' read ' + url;
if (name === 'codex') fs.writeFileSync(args[args.indexOf('-o') + 1], reply);
else console.log(reply);
`;
  for (const name of ['claude', 'codex', 'gemini']) fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;

  const db = await openDb(':memory:');
  const app = await createApp({ db, ask: askCouncilor });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const { port } = server.address();
  t.after(async () => {
    process.env.PATH = oldPath;
    fs.rmSync(bin, { recursive: true, force: true });
    server.close();
    await db.close();
  });

  await call(port, 'POST', '/api/messages', { body: { author: 'Roman', body: 'check https://example.com/page' } });
  for (const member of ['claude', 'codex', 'gemix']) {
    assert.equal((await call(port, 'POST', `/api/ai/${member}`, { body: {} })).status, 201);
  }
  const bodies = (await call(port, 'GET', '/api/messages')).body.messages.map((m) => m.body);
  for (const name of ['claude', 'codex', 'gemini']) assert.ok(bodies.includes(`${name} read https://example.com/page`));
});
