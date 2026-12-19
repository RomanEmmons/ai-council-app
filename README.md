# AI Council

A local group chat where you and three AI councilors (Claude, Codex, Gemini) discuss a question.
React frontend, Express backend, SQLite history.

## Chat files

Each conversation has its own folder, `~/AI Council Files/chat-<number>`. The councilors can read the files in it
and create or replace text files there; replies link to them. Earlier versions are kept in `.history`.
They cannot reach other folders. To share a file from elsewhere, attach it.

## Requirements

- Node.js 20.19 or newer
- `claude` (Claude Code), signed in
- `codex` (Codex CLI), signed in
- `gemini`, a command that accepts `--web`, `--image <file>` and a prompt as its last argument,
  with `GEMINI_API_KEY` set (adjust `backend/councilors.js` if your Gemini CLI differs)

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
other, for up to the number of **Discussion rounds** (default 1). The discussion ends early when
all of them pass. An **Ask** button gets only that councilor, sends it any typed message, and ends the discussion rounds; a reply
already running still arrives.
Keep the page open while they talk. Each turn is a model call and may cost money.

## Web access

All three councilors can search the web and open public URLs. There is nothing extra to set up:
no new keys or variables, and the permissions are passed on each run.

| Councilor | How it is switched on | Limits |
| --- | --- | --- |
| claude | `--tools` and `--allowedTools` `WebSearch,WebFetch` | Refuses localhost. WebFetch gives the model a summary of long pages, not the full text. A redirect to another host takes a second fetch. |
| codex | `-c web_search="live"` | Searches and opens pages on OpenAI's side. `browser_use` stays off, so it cannot click or sign in. |
| gemix | `gemini --web` (URL context and Google Search) | Up to 20 URLs per request, public pages only. Search needs quota on your key (see below). |

None of them can read pages behind a login, or click around a site.

**Gemini search quota.** Google Search has its own quota and billing. If your key has none, `gemini`
retries with URL reading only and tells the model that search is off. Turning on billing for the key
in Google AI Studio should enable it; Google charges for searches beyond a free allowance.

**Risk.** A web page can contain text written to steer a model. The councilors are told to treat
pages as data and not to put chat or file contents into URLs or searches, but that is an instruction,
not a guarantee. Do not attach secrets to a chat where anyone shares links you do not trust.

## Files

Attach `.pdf`, `.csv`, `.tsv`, `.txt` or `.md` files.
Up to 5 files of 15 MB each per message. The backend extracts the text (no OCR for scanned PDFs),
keeps up to 100,000 characters per file, and sends at most 200,000 characters of file text per call.
**The text goes to every councilor you send to**, so do not attach anything they should not see.

## Privacy

- Chat history stays in `backend/council.db`, which git ignores.
- Asking a councilor sends the whole conversation (very long ones drop the oldest councilor messages) and its
  newest images to that provider, which may cost money.
- The backend listens on 127.0.0.1 only and accepts requests only from the local chat page.
- Councilors run with file, command and plugin tools switched off where the CLI allows it; only web
  search and page reading are on. Keep secrets out of the chat.
