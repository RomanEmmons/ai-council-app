// Each conversation has one folder the councilors can read and write. They never
// touch the disk themselves: the server reads the folder into their prompt, and
// writes the file blocks found in their replies, only inside that folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readAttachments } = require('./attachments');

// Outside the repository, so chat files are never committed.
const FILES_ROOT = path.resolve(process.env.COUNCIL_FILES || path.join(os.homedir(), 'AI Council Files'));

const WRITABLE = new Set([
  '.md', '.txt', '.csv', '.tsv', '.json', '.html', '.css', '.js', '.jsx', '.ts', '.tsx',
  '.py', '.java', '.sql', '.svg', '.xml', '.yml', '.yaml',
]);
const MAX_WRITE = 500_000;
const MAX_LISTED = 30;
const HISTORY = '.history'; // earlier versions of overwritten files

const folderFor = (conversation) => path.join(FILES_ROOT, `chat-${Number(conversation)}`);

// Returns the parts of a safe relative path, or null. No "..", hidden or absolute names.
function safeParts(name) {
  const parts = String(name).trim().split('/');
  const ok = parts.length <= 4 && parts.every((p) => /^[\p{L}\p{N}_][\p{L}\p{N}_ .()-]{0,99}$/u.test(p));
  return ok ? parts : null;
}

// The real location of an existing file inside the folder, or null. Links that
// lead out of the folder are refused.
function findFile(conversation, name) {
  const parts = safeParts(name);
  if (!parts) return null;
  try {
    const root = fs.realpathSync(folderFor(conversation));
    const file = fs.realpathSync(path.join(root, ...parts));
    return file.startsWith(root + path.sep) && fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

function writeFile(conversation, name, content) {
  const parts = safeParts(name);
  if (!parts) throw new Error('that file name is not allowed');
  if (!WRITABLE.has(path.extname(parts[parts.length - 1]).toLowerCase())) throw new Error('that file type is not allowed');
  if (content.length > MAX_WRITE) throw new Error('the file is too large');

  fs.mkdirSync(folderFor(conversation), { recursive: true });
  const root = fs.realpathSync(folderFor(conversation));
  // Built one level at a time, so a link cannot send the write elsewhere.
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir);
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('that folder is not allowed');
  }
  const file = path.join(dir, parts[parts.length - 1]);
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile()) throw new Error('that name is not a regular file');
    const old = path.join(root, HISTORY);
    fs.mkdirSync(old, { recursive: true });
    fs.copyFileSync(file, path.join(old, `${Date.now()}-${parts.join('_')}`));
  }
  fs.writeFileSync(file, content);
  return parts.join('/');
}

// Links and hidden files are skipped, so the walk stays inside the folder.
function walk(dir, prefix = '', depth = 0) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    if (entry.isFile()) return [prefix + entry.name];
    if (!entry.isDirectory() || depth >= 3) return [];
    return walk(path.join(dir, entry.name), `${prefix}${entry.name}/`, depth + 1);
  });
}

// Newest first.
function listFiles(conversation) {
  const root = folderFor(conversation);
  if (!fs.existsSync(root)) return [];
  return walk(root)
    .map((name) => ({ name, file: findFile(conversation, name) }))
    .filter((f) => f.file)
    .map(({ name, file }) => ({ name, file, modified: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.modified - a.modified)
    .slice(0, MAX_LISTED);
}

// The folder's files with their text, for the prompt. Unreadable types are listed by name.
async function readWorkspace(conversation) {
  const files = [];
  for (const { name, file } of listFiles(conversation)) {
    let text = null;
    let truncated = false;
    try {
      if (WRITABLE.has(path.extname(file).toLowerCase()) && !/\.(md|txt|csv|tsv)$/i.test(file)) {
        if (fs.statSync(file).size <= MAX_WRITE) text = fs.readFileSync(file, 'utf8');
      } else {
        const [read] = await readAttachments([{ path: file }]);
        if (!read.mime) ({ text, truncated } = read);
      }
    } catch {
      // Too large or not a readable type.
    }
    files.push({ name, text, truncated });
  }
  return files;
}

// A file block in a reply:  <<<WRITE name  /  contents  /  WRITE>>>
const BLOCK = /^[ \t]*<<<[ \t]*WRITE[ \t]+(.+?)[ \t]*\n([\s\S]*?)\n?^[ \t]*WRITE[ \t]*>{2,}[ \t]*$/gm;

// Saves every block and leaves a one-line note with a link in its place.
function saveBlocks(conversation, reply) {
  return reply.replace(BLOCK, (whole, name, content) => {
    try {
      const saved = writeFile(conversation, name, `${content}\n`);
      return `📄 Saved [${saved}](file:${encodeURIComponent(saved)})`;
    } catch (err) {
      return `⚠️ Could not save "${name}": ${err.message}.`;
    }
  });
}

module.exports = { FILES_ROOT, folderFor, findFile, writeFile, listFiles, readWorkspace, saveBlocks };
