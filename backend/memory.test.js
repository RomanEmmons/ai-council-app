const test = require('node:test');
const assert = require('node:assert');
const { openDb, messageTable } = require('./dbSetup');
const { compact, summarizeOld } = require('./memory');

test('old messages are summarized once, and matching ones still come through', async (t) => {
  const db = await openDb(':memory:');
  t.after(() => db.close());
  for (let id = 1; id <= 130; id += 1) {
    const author = id === 5 ? 'Roman' : 'codex';
    const body = id === 5 ? 'my pension balance is 4321' : id === 7 ? 'x'.repeat(900) : `filler ${id}`;
    await db.run('INSERT INTO message_ids (id, conversation_id) VALUES (?, 1)', [id]);
    await db.run(`INSERT INTO ${messageTable(1)} (id, author, body, source) VALUES (?, ?, ?, 'cli')`, [id, author, body]);
  }
  await db.run(`UPDATE ${messageTable(1)} SET body = 'what was my pension balance?', author = 'Roman' WHERE id = 130`);
  let calls = 0;
  const summarize = async (block) => { calls += 1; return `notes from #${block[0].id}`; };
  await summarizeOld(db, messageTable(1), 1, summarize);
  await summarizeOld(db, messageTable(1), 1, summarize);
  assert.equal(calls, 2);

  const history = await db.all(`SELECT * FROM ${messageTable(1)} ORDER BY id`);
  const file = { text: `start ${'a'.repeat(30_000)} pension 99 ${'b'.repeat(30_000)}`, truncated: 0 };
  history[2].files = [file];
  const sent = compact(history, await db.all('SELECT * FROM summaries ORDER BY from_id'));
  const ids = sent.history.map((m) => m.id);
  assert.match(sent.summary, /notes from #1[\s\S]*notes from #41/);
  assert.ok(ids.includes(5) && ids.includes(81) && ids.includes(130) && !ids.includes(7) && !ids.includes(20));
  const cut = sent.history.find((m) => m.id === 3).files[0].text;
  assert.ok(cut.length < 12_000 && cut.includes('pension 99'));
  assert.equal(file.text.length > 60_000, true);
  assert.deepEqual(compact(history, []).history, history);
});
