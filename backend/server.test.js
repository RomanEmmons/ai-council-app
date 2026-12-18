const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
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
  const ask = async (member) => {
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

  const react = (member, value) =>
    call(port, 'POST', `/api/messages/${sent.body.id}/reaction`, { body: { member, value } });
  await react('claude', 1);
  await react('gemix', 1);
  await react('gemix', -1); // changing a reaction replaces it

  const { messages } = (await call(port, 'GET', '/api/messages')).body;
  assert.deepEqual(messages.map((m) => [m.author, m.source]), [['Roman', 'typed'], ['claude', 'cli']]);
  assert.deepEqual(messages[0].likes, ['claude']);
  assert.deepEqual(messages[0].dislikes, ['gemix']);

  assert.equal((await call(port, 'POST', '/api/messages', { body: { author: 'x', body: 'y' } })).status, 422);
  assert.equal((await call(port, 'GET', '/api/messages', { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call(port, 'GET', '/api/messages', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call(port, 'POST', '/api/ai/claude')).status, 415);
});
