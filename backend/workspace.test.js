const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.COUNCIL_FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'council-files-'));
process.env.PORT = '3017';
const workspace = require('./workspace');
const { openDb } = require('./dbSetup');
const { createApp } = require('./server');

test('file blocks are saved inside the chat folder only, and read back', async () => {
  const note = workspace.saveBlocks(1, 'Here:\n<<<WRITE site/index.html\n<h1>hi</h1>\nLIKE #1\nWRITE>>>\nDone');
  assert.match(note, /Saved \[site\/index\.html\]\(file:site%2Findex\.html\)/);
  assert.match(workspace.saveBlocks(3, '<<<WRITE a.md\nx\nWRITE>>'), /Saved/);
  for (const bad of ['../x.md', '/etc/x.md', '.env', 'run.sh', 'a/../../x.md']) {
    assert.match(workspace.saveBlocks(1, `<<<WRITE ${bad}\nx\nWRITE>>>`), /Could not save/);
  }
  fs.symlinkSync(os.tmpdir(), path.join(workspace.folderFor(1), 'out'));
  assert.match(workspace.saveBlocks(1, '<<<WRITE out/x.md\nx\nWRITE>>>'), /Could not save/);
  assert.equal((await workspace.readWorkspace(1))[0].text, '<h1>hi</h1>\nLIKE #1\n');
  assert.deepEqual(await workspace.readWorkspace(2), []);
  assert.equal(workspace.findFile(2, 'site/index.html'), null);
});

test('a reply saves a file, links it, and keeps busy and files to its own chat', async (t) => {
  const db = await openDb(':memory:');
  let seen;
  const app = await createApp({ db, ask: async (member, history, options) => {
    seen = options.workspace;
    return '<<<WRITE plan.md\n# Plan\nWRITE>>>';
  } });
  const server = app.listen(3017, '127.0.0.1');
  t.after(() => { server.close(); return db.close(); });
  await new Promise((resolve, reject) => server.on('listening', resolve).on('error', reject));
  const base = 'http://127.0.0.1:3017/api';
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

  const { id: other } = await post('/conversations', {});
  await post('/messages', { author: 'Roman', body: 'make a plan', conversation: other });
  await post('/ai/claude', { conversation: other });
  assert.ok(Array.isArray(seen));
  const list = await (await fetch(`${base}/messages?conversation=${other}`)).json();
  assert.deepEqual(list.files, ['plan.md']);
  assert.equal(list.messages.at(-1).body, '📄 Saved [plan.md](file:plan.md)');
  const file = await fetch(`${base}/files/${other}/plan.md`);
  assert.equal(await file.text(), '# Plan\n');
  assert.equal(file.headers.get('content-security-policy'), 'sandbox allow-scripts');
  assert.equal((await fetch(`${base}/files/${other}/..%2F..%2Fx`)).status, 404);
});
