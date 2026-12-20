// Keeps long chats small. Older messages are summarized once, in blocks, and the
// summaries are stored. Each reply then gets the summaries, the older messages and
// file passages that match what is being discussed now, and the recent messages.

const RECENT = 40; // newest messages, always sent whole
const BLOCK = 40; // messages per summary
const SHORT = 600; // Roman's older messages up to this length are kept whole
const SHORT_BUDGET = 30_000;
const MATCHES = 12; // older messages pulled back because they match
const PASSAGE = 2_000; // characters per piece of an older attached file
const FILE_HEAD = 1_500;
const PASSAGES = 4;

const COMMON = new Set(('the and for are but not you your with that this from have has had was were will would can could '
  + 'should what when where which who how why all any our their them they then than its his her about into over more '
  + 'just like also only some such each here there been being does did done use using want need get got one two').split(' '));

const words = (text) => (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter((w) => !COMMON.has(w));

// Ranks items by the query words they contain. Rare words count for more.
function search(items, textOf, query, limit) {
  const wanted = new Set(words(query));
  const found = items.map((item) => ({ item, has: new Set(words(textOf(item)).filter((w) => wanted.has(w))) }));
  const count = new Map();
  for (const { has } of found) for (const w of has) count.set(w, (count.get(w) || 0) + 1);
  const score = (has) => [...has].reduce((sum, w) => sum + Math.log(1 + items.length / count.get(w)), 0);
  return found.filter((f) => f.has.size)
    .sort((a, b) => score(b.has) - score(a.has))
    .slice(0, limit)
    .map((f) => f.item);
}

// The complete blocks of messages that are old enough to summarize.
function blocks(history) {
  const out = [];
  for (let i = 0; i + BLOCK <= history.length - RECENT; i += BLOCK) out.push(history.slice(i, i + BLOCK));
  return out;
}

// Returns the messages to send whole, and notes standing in for the rest. A block
// without a summary yet is sent whole, so nothing is ever missing.
function compact(history, summaries) {
  const byStart = new Map(summaries.map((s) => [s.from_id, s]));
  const notes = [];
  const older = [];
  for (const block of blocks(history)) {
    const summary = byStart.get(block[0].id);
    if (!summary || summary.to_id !== block[block.length - 1].id) continue;
    notes.push(`Messages #${summary.from_id} to #${summary.to_id}:\n${summary.text}`);
    older.push(...block);
  }
  if (!older.length) return { history, summary: '' };

  const romans = history.filter((m) => m.author === 'Roman').slice(-3);
  const query = [...romans, ...history.slice(-2)].map((m) => m.body).join('\n');
  const keep = new Set(search(older, (m) => m.body, query, MATCHES));
  let room = SHORT_BUDGET;
  for (const m of [...older].reverse()) {
    if (m.author === 'Roman' && m.body.length <= SHORT && (room -= m.body.length) >= 0) keep.add(m);
    if (m.files?.length) keep.add(m); // attachments stay reachable
  }

  // Long older files are cut to their opening and the passages that match.
  const dropped = new Set(older);
  const shorter = (file) => {
    if (file.mime || file.text.length <= FILE_HEAD + PASSAGES * PASSAGE) return file;
    const pieces = [];
    for (let i = FILE_HEAD; i < file.text.length; i += PASSAGE) pieces.push({ at: i, text: file.text.slice(i, i + PASSAGE) });
    const best = search(pieces, (p) => p.text, query, PASSAGES).sort((a, b) => a.at - b.at);
    const text = [file.text.slice(0, FILE_HEAD), ...best.map((p) => p.text)].join('\n[...]\n');
    return { ...file, text, truncated: 1 };
  };
  const selected = history
    .filter((m) => !dropped.has(m) || keep.has(m))
    .map((m) => (dropped.has(m) && m.files?.length ? { ...m, files: m.files.map(shorter) } : m));
  return { history: selected, summary: notes.join('\n\n') };
}

const running = new Set();

// Writes any missing summaries for one chat, one at a time.
async function summarizeOld(db, table, conversation, summarize) {
  if (running.has(conversation)) return;
  running.add(conversation);
  try {
    const history = await db.all(`SELECT * FROM ${table} ORDER BY id`);
    const done = new Set((await db.all('SELECT from_id FROM summaries WHERE conversation_id = ?', [conversation]))
      .map((s) => s.from_id));
    for (const block of blocks(history)) {
      if (done.has(block[0].id)) continue;
      const text = await summarize(block);
      await db.run('INSERT OR REPLACE INTO summaries (conversation_id, from_id, to_id, text) VALUES (?, ?, ?, ?)',
        [conversation, block[0].id, block[block.length - 1].id, text]);
    }
  } catch (err) {
    console.error(`Could not summarize chat ${conversation}: ${err.message}`);
  } finally {
    running.delete(conversation);
  }
}

module.exports = { search, compact, summarizeOld, search, RECENT, BLOCK };
