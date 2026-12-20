const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readShared } = require('./shared');

test('reads the shared folder but not hidden files, links or excluded folders', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'council-shared-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'council-outside-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');
  fs.writeFileSync(path.join(root, '.env'), 'KEY=hidden');
  fs.writeFileSync(path.join(root, 'plan.md'), 'the garden plan');
  fs.mkdirSync(path.join(root, 'chats'));
  fs.writeFileSync(path.join(root, 'chats', 'other.md'), 'another chat');
  fs.symlinkSync(outside, path.join(root, 'link'));

  const shared = await readShared({ root, exclude: [path.join(root, 'chats')], query: 'garden' });
  assert.deepStrictEqual(shared.names, ['plan.md']);
  assert.deepStrictEqual(shared.files, [{ name: 'plan.md', text: 'the garden plan', partial: false }]);
});

test('a file asked for by name is sent first and in full', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'council-shared-'));
  for (const n of [1, 2, 3, 4, 5]) fs.writeFileSync(path.join(root, `filler-${n}.txt`), 'budget '.repeat(10_000));
  fs.writeFileSync(path.join(root, 'quarterly-report.txt'), 'figures '.repeat(10_000));

  const shared = await readShared({ root, query: 'read quarterly-report and the budget' });
  assert.strictEqual(shared.files[0].name, 'quarterly-report.txt');
  assert.strictEqual(shared.files[0].partial, false);
  assert.ok(shared.files.reduce((sum, f) => sum + f.text.length, 0) <= 150_000);
});
