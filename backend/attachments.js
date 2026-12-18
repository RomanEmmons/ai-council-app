// Turns files Roman attaches (uploaded or by path) into plain text for the chat.
// The councilors never get file access themselves; they only see this text.
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

const TYPES = ['.pdf', '.csv', '.tsv', '.txt', '.md'];
const MAX_FILES = 5;
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_CHARS = 100_000;

class AttachmentError extends Error {}

function cleanPath(input) {
  let p = input.trim().replace(/^(['"])(.*)\1$/, '$2').replace(/\\(.)/g, '$1');
  if (p === '~' || p.startsWith('~/')) p = os.homedir() + p.slice(1);
  if (!path.isAbsolute(p)) throw new AttachmentError(`Use a full path, starting with / or ~/ : ${input}`);
  return p;
}

function checkType(name) {
  if (!TYPES.includes(path.extname(name).toLowerCase())) {
    throw new AttachmentError(`${name}: only ${TYPES.join(', ')} files can be attached`);
  }
}

async function load(file) {
  if (typeof file?.path === 'string') {
    let full = cleanPath(file.path);
    try {
      full = await fs.realpath(full); // so a link cannot disguise another file type
      checkType(full);
      const info = await fs.stat(full);
      if (!info.isFile()) throw new AttachmentError(`Not a file: ${file.path}`);
      if (info.size > MAX_BYTES) throw new AttachmentError(`${path.basename(full)} is over 15 MB`);
      return { name: path.basename(full), data: await fs.readFile(full) };
    } catch (err) {
      if (err instanceof AttachmentError) throw err;
      throw new AttachmentError(`Cannot read ${file.path} (${err.code || err.message})`);
    }
  }
  if (typeof file?.name !== 'string' || typeof file?.data !== 'string') throw new AttachmentError('Invalid file');
  const name = path.basename(file.name);
  checkType(name);
  const data = Buffer.from(file.data, 'base64');
  if (data.length > MAX_BYTES) throw new AttachmentError(`${name} is over 15 MB`);
  return { name, data };
}

async function toText(name, data) {
  if (path.extname(name).toLowerCase() !== '.pdf') return data.toString('utf8');
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(data)), { mergePages: true });
    return text;
  } catch (err) {
    throw new AttachmentError(`${name}: could not read this PDF (${err.message})`);
  }
}

async function readAttachments(files = []) {
  if (!Array.isArray(files) || files.length > MAX_FILES) {
    throw new AttachmentError(`Attach up to ${MAX_FILES} files per message`);
  }
  const results = [];
  for (const file of files) {
    const { name, data } = await load(file);
    const text = (await toText(name, data)).replaceAll('\0', '').trim();
    if (!text) throw new AttachmentError(`${name}: no readable text (a scanned PDF needs OCR first)`);
    results.push({ name, text: text.slice(0, MAX_CHARS), truncated: text.length > MAX_CHARS ? 1 : 0 });
  }
  return results;
}

module.exports = { readAttachments, AttachmentError, TYPES };
