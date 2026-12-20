// A folder every chat can read, set by COUNCIL_SHARED. Nothing here is ever
// written. The councilors get a list of the files, plus the text of the ones that
// best match what is being discussed.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { readAttachments, IMAGE_TYPES } = require('./attachments');
const { search } = require('./memory');

const run = promisify(execFile);
const TEXT = new Set(('.md .txt .csv .tsv .json .html .htm .css .js .jsx .ts .tsx .py .java .sql .svg .xml .yml .yaml '
  + '.sh .log .eml .command').split(' '));
const SKIP = new Set(['node_modules', 'dist', 'package-lock.json']);
const MAX_LISTED = 500;
const MAX_DEPTH = 6;
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_TEXT = 500_000; // characters kept from one file
const BUDGET = 150_000; // characters of file text per reply
const EXCERPT = 2_000;
const MAX_SHARED_IMAGES = 4;

// Hidden files, links and the excluded folders are skipped, so secrets such as
// .env stay private and the walk cannot leave the folder.
function walk(root, exclude, dir = root, depth = 0, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= MAX_LISTED) break;
    // Chat databases are left out entirely.
    if (entry.name.startsWith('.') || SKIP.has(entry.name) || /\.db(-\w+)?$/.test(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isFile()) {
      out.push({ name: path.relative(root, full), file: full });
    } else if (entry.isDirectory() && depth < MAX_DEPTH && !exclude.includes(full)) {
      walk(root, exclude, full, depth + 1, out);
    }
  }
  return out;
}

const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const unzip = async (args) => (await run('unzip', args, { maxBuffer: 32 * 1024 * 1024 })).stdout;

// A spreadsheet as tab separated rows, one section per sheet.
async function spreadsheet(file) {
  const textOf = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join('');
  const entries = (await unzip(['-Z1', file])).split('\n');
  const strings = entries.includes('xl/sharedStrings.xml')
    ? [...(await unzip(['-p', file, 'xl/sharedStrings.xml'])).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]))
    : [];
  const names = [...(await unzip(['-p', file, 'xl/workbook.xml'])).matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => m[1]);
  const sheets = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  let out = '';
  for (const [i, sheet] of sheets.entries()) {
    if (out.length > MAX_TEXT) break;
    const rows = [...(await unzip(['-p', file, sheet])).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((row) =>
      [...row[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map(([, attrs, inner = '']) => {
        const value = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        if (/t="s"/.test(attrs)) return strings[Number(value)] ?? '';
        return value ?? textOf(inner);
      }).join('\t'));
    out += `## ${names[i] || sheet}\n${rows.join('\n')}\n`;
  }
  return unescapeXml(out);
}

async function extract(file, size) {
  const type = path.extname(file).toLowerCase();
  if (type === '.zip') {
    const entries = (await unzip(['-Z1', file])).split('\n').filter(Boolean);
    const more = entries.length > 100 ? `\n(and ${entries.length - 100} more)` : '';
    return `A zip archive. Only the names inside can be seen:\n${entries.slice(0, 100).join('\n')}${more}`;
  }
  if (size > MAX_BYTES) return null;
  if (type === '.xlsx') return spreadsheet(file);
  if (type === '.pdf') return (await readAttachments([{ path: file }]))[0].text;
  if (TEXT.has(type)) return fs.readFileSync(file, 'utf8').replaceAll('\0', '');
  return null;
}

const cache = new Map(); // file -> { key, text }

async function textOf(file) {
  try {
    const { size, mtimeMs } = fs.statSync(file);
    const key = `${size}:${mtimeMs}`;
    if (cache.get(file)?.key !== key) {
      let text = null;
      try {
        text = (await extract(file, size))?.slice(0, MAX_TEXT) ?? null;
      } catch {
        // Unreadable, for instance too large to unpack or a scanned PDF.
      }
      cache.set(file, { key, text });
    }
    return cache.get(file).text;
  } catch {
    return null;
  }
}

// A file is asked for when its name, with or without the extension, is written out.
function mentioned(name, query) {
  const base = path.basename(name).toLowerCase();
  const stem = base.slice(0, base.length - path.extname(base).length);
  const q = query.toLowerCase();
  return q.includes(base) || (stem.length >= 6 && q.includes(stem));
}

// The pieces of a long file that match the query, after its opening.
function excerpt(text, query, room) {
  const pieces = [];
  for (let i = EXCERPT; i < text.length; i += EXCERPT) pieces.push(text.slice(i, i + EXCERPT));
  const found = new Set(search(pieces, (p) => p, query, Math.max(0, Math.floor(room / EXCERPT) - 1)));
  return [text.slice(0, EXCERPT), ...pieces.filter((p) => found.has(p))].join('\n[...]\n').slice(0, room);
}

// Returns every file's name, the text of the most relevant ones, and any images
// that were asked for by name.
async function readShared({ root, exclude = [], query = '' }) {
  const files = walk(root, exclude);
  for (const f of files) f.text = await textOf(f.file);

  const named = files.filter((f) => mentioned(f.name, query));
  const matched = search(files, (f) => `${f.name}\n${f.text || ''}`, query, files.length);
  const ranked = [...new Set([...named, ...matched, ...files])].filter((f) => f.text);

  let room = BUDGET;
  const sent = [];
  for (const f of ranked) {
    if (room < EXCERPT) break;
    // One file may not crowd out the rest unless it was asked for.
    const limit = Math.min(room, named.includes(f) ? room : BUDGET / 4);
    const text = f.text.length <= limit ? f.text : excerpt(f.text, query, limit);
    room -= text.length;
    sent.push({ name: f.name, text, partial: text.length < f.text.length });
  }

  const images = [];
  for (const f of named) {
    const mime = IMAGE_TYPES[path.extname(f.file).toLowerCase()];
    if (!mime || images.length >= MAX_SHARED_IMAGES || fs.statSync(f.file).size > 5 * 1024 * 1024) continue;
    images.push({ name: f.name, mime, data: fs.readFileSync(f.file), text: '' });
  }
  return { names: files.map((f) => f.name), files: sent, images };
}

module.exports = { readShared };
