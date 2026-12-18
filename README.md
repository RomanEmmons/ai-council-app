# AI Council

A local group chat where you and three AI councilors (Claude, Codex, Gemini) discuss a question.
React frontend, Express backend, SQLite history.

## Requirements

- Node.js 20.19 or newer
- `claude` (Claude Code), signed in
- `codex` (Codex CLI), signed in
- `gemini`, a command that accepts a prompt as its argument, with `GEMINI_API_KEY` set
  (adjust `backend/councilors.js` if your Gemini CLI differs)

## Run

```sh
cd backend && npm install && npm start
```

```sh
cd frontend && npm install && npm start
```

Open http://localhost:3000. Tests: `cd backend && npm test`.

## Sending

A message you send as Roman goes to all three councilors unless you pick one under **Send to**.
The first replies are independent, and a councilor with nothing useful to add may pass. The councilors then take turns reading and answering each
other, for up to the number of **Discussion rounds** (default 2). The discussion ends early when
all of them pass. **Stop discussion** prevents further turns; a reply already running still arrives.
Keep the page open while they talk. Each turn is a model call and may cost money.

## Files

As Roman, attach `.pdf`, `.csv`, `.tsv`, `.txt` or `.md` files, or paste their full paths.
Up to 5 files of 15 MB each per message. The backend extracts the text (no OCR for scanned PDFs),
keeps up to 100,000 characters per file, and sends at most 200,000 characters of file text per call.
**The text goes to every councilor you send to**, so do not attach anything they should not see.

## Privacy

- Chat history stays in `backend/council.db`, which git ignores.
- Asking a councilor sends the last 40 messages to that provider, which may cost money.
- The backend listens on 127.0.0.1 only and accepts requests only from the local chat page.
- Councilors run with tools switched off where the CLI allows it. Keep secrets out of the chat.
