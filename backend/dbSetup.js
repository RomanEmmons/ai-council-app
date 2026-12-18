const path = require('path');
const sqlite3 = require('sqlite3');

const DB_PATH = process.env.COUNCIL_DB || path.join(__dirname, 'council.db');

const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  author     TEXT NOT NULL,
  body       TEXT NOT NULL,
  source     TEXT NOT NULL CHECK (source IN ('typed', 'cli')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  member     TEXT NOT NULL,
  value      INTEGER NOT NULL CHECK (value IN (-1, 1)),
  PRIMARY KEY (message_id, member)
);
CREATE TABLE IF NOT EXISTS attachments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  text       TEXT NOT NULL,
  truncated  INTEGER NOT NULL DEFAULT 0,
  mime       TEXT,
  data       BLOB
);
`;

// Databases made before images could be attached lack these columns.
function addImageColumns(db) {
  return new Promise((resolve, reject) => {
    db.all('PRAGMA table_info(attachments)', (err, columns) => {
      if (err) return reject(err);
      if (columns.some((c) => c.name === 'data')) return resolve();
      return db.exec('ALTER TABLE attachments ADD COLUMN mime TEXT; ALTER TABLE attachments ADD COLUMN data BLOB;',
        (e) => (e ? reject(e) : resolve()));
    });
  });
}

// Opens the database, creates any missing tables, and returns promise helpers.
function openDb(file = DB_PATH) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, (openErr) => {
      if (openErr) return reject(openErr);
      db.exec(SCHEMA, async (schemaErr) => {
        if (schemaErr) return reject(schemaErr);
        try {
          await addImageColumns(db);
        } catch (err) {
          return reject(err);
        }
        resolve({
          all: (sql, params = []) =>
            new Promise((res, rej) => db.all(sql, params, (e, rows) => (e ? rej(e) : res(rows)))),
          run: (sql, params = []) =>
            new Promise((res, rej) =>
              db.run(sql, params, function done(e) {
                return e ? rej(e) : res({ id: this.lastID, changes: this.changes });
              })
            ),
          close: () => new Promise((res, rej) => db.close((e) => (e ? rej(e) : res()))),
        });
      });
    });
  });
}

module.exports = { openDb, DB_PATH };

if (require.main === module) {
  openDb()
    .then((db) => db.close())
    .then(() => console.log(`Database ready: ${DB_PATH}`))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
