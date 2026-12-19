const path = require('path');
const sqlite3 = require('sqlite3');

const DB_PATH = process.env.COUNCIL_DB || path.join(__dirname, 'council.db');

// Every conversation keeps its messages in its own table, messages_<id>. message_ids
// hands out ids that are unique across them, so reactions and files can point at one.
const REACTIONS = `(
  message_id INTEGER NOT NULL REFERENCES message_ids(id) ON DELETE CASCADE,
  member     TEXT NOT NULL,
  value      INTEGER NOT NULL CHECK (value IN (-1, 1)),
  PRIMARY KEY (message_id, member)
)`;
const ATTACHMENTS = `(
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES message_ids(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  text       TEXT NOT NULL,
  truncated  INTEGER NOT NULL DEFAULT 0,
  mime       TEXT,
  data       BLOB
)`;
const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS conversations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS message_ids (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS summaries (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  from_id         INTEGER NOT NULL,
  to_id           INTEGER NOT NULL,
  text            TEXT NOT NULL,
  PRIMARY KEY (conversation_id, from_id)
);
CREATE TABLE IF NOT EXISTS reactions ${REACTIONS};
CREATE TABLE IF NOT EXISTS attachments ${ATTACHMENTS};
`;

// A table name cannot be a query parameter, so only a whole number is let through.
function messageTable(conversation) {
  if (!Number.isInteger(conversation) || conversation < 1) throw new Error('Invalid conversation');
  return `messages_${conversation}`;
}

function messageTableSchema(conversation) {
  return `CREATE TABLE IF NOT EXISTS ${messageTable(conversation)} (
  id         INTEGER PRIMARY KEY REFERENCES message_ids(id) ON DELETE CASCADE,
  author     TEXT NOT NULL,
  body       TEXT NOT NULL,
  source     TEXT NOT NULL CHECK (source IN ('typed', 'cli')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);`;
}

// Moves a database that kept every message in one `messages` table, all or nothing.
async function moveOldMessages({ all, exec }) {
  if (!(await all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'")).length) return;
  const columns = (await all('PRAGMA table_info(attachments)')).map((c) => c.name);
  const images = columns.includes('data') ? 'mime, data' : 'NULL, NULL';
  await exec('PRAGMA foreign_keys = OFF');
  try {
    await exec(`BEGIN;
      INSERT INTO conversations (id, title) VALUES (1, 'First conversation');
      ${messageTableSchema(1)}
      INSERT INTO message_ids (id, conversation_id) SELECT id, 1 FROM messages;
      INSERT INTO messages_1 (id, author, body, source, created_at)
        SELECT id, author, body, source, created_at FROM messages;
      CREATE TABLE new_reactions ${REACTIONS};
      INSERT INTO new_reactions SELECT message_id, member, value FROM reactions;
      CREATE TABLE new_attachments ${ATTACHMENTS};
      INSERT INTO new_attachments SELECT id, message_id, name, text, truncated, ${images} FROM attachments;
      DROP TABLE reactions;
      DROP TABLE attachments;
      DROP TABLE messages;
      ALTER TABLE new_reactions RENAME TO reactions;
      ALTER TABLE new_attachments RENAME TO attachments;
      COMMIT;`);
  } catch (err) {
    await exec('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await exec('PRAGMA foreign_keys = ON');
  }
}

// Opens the database, creates any missing tables, and returns promise helpers.
function openDb(file = DB_PATH) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, async (openErr) => {
      if (openErr) return reject(openErr);
      const helpers = {
        all: (sql, params = []) =>
          new Promise((res, rej) => db.all(sql, params, (e, rows) => (e ? rej(e) : res(rows)))),
        run: (sql, params = []) =>
          new Promise((res, rej) =>
            db.run(sql, params, function done(e) {
              return e ? rej(e) : res({ id: this.lastID, changes: this.changes });
            })
          ),
        exec: (sql) => new Promise((res, rej) => db.exec(sql, (e) => (e ? rej(e) : res()))),
        close: () => new Promise((res, rej) => db.close((e) => (e ? rej(e) : res()))),
      };
      try {
        await helpers.exec(SCHEMA);
        await moveOldMessages(helpers);
        if (!(await helpers.all('SELECT 1 FROM conversations LIMIT 1')).length) {
          await helpers.exec(`INSERT INTO conversations (id, title) VALUES (1, 'New chat'); ${messageTableSchema(1)}`);
        }
        return resolve(helpers);
      } catch (err) {
        db.close();
        return reject(err);
      }
    });
  });
}

module.exports = { openDb, DB_PATH, messageTable, messageTableSchema };

if (require.main === module) {
  openDb()
    .then((db) => db.close())
    .then(() => console.log(`Database ready: ${DB_PATH}`))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
