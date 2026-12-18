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

## Privacy

- Chat history stays in `backend/council.db`, which git ignores.
- Asking a councilor sends the last 40 messages to that provider, which may cost money.
- The backend listens on 127.0.0.1 only and accepts requests only from the local chat page.
- Councilors run with tools switched off where the CLI allows it. Keep secrets out of the chat.
