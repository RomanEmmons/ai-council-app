const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildPrompt } = require('./councilors');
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
