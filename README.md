# AI Council

**A group chat where you put a question to Claude, Codex and Gemini at once, and they answer, challenge
and build on each other.**

It runs on your own machine, drives each model through its command-line tool, and keeps the history in a
local SQLite database.

`React 19` · `Vite` · `Node.js` · `Express` · `SQLite`

## Why a council

A single model gives one answer, usually a confident one. Checking it means copying it into a second tool,
explaining the context again, and carrying the objections back by hand. The council does that in one place.

- **Independent first answers.** Each model replies before seeing the others, so the first round is not
  three echoes of whoever answered first.
- **Then a real discussion.** They take turns reading the chat, correcting and conceding points by name.
  A model with nothing to add passes.
- **Disagreement is the signal.** Agreement raises confidence, though it does not prove anything. Where
  they split is where to check the facts yourself.
- **Shared context.** Explain the problem and attach the files once, and all three work from them.
- **You stay in charge.** Ask everyone or only one, pick each one's model, and set how long they debate.

## Use cases

| Use case | What the council adds |
| --- | --- |
| Design and architecture decisions | Competing proposals, with the trade-offs argued out |
| Code and plan review | A second and third reader who look for what the first one missed |
| Research | Each can search the web and cite sources, and the others can question them |
| Reading documents and data | Attach a PDF, CSV or screenshot and compare how each reads it |
| Writing and drafting | Several drafts, then critique, saved as files in the chat's folder |
| Planning big decisions | Career, budget or project plans stress-tested from more than one angle |

It is a thinking aid. The models can all be wrong together, so it does not replace professional advice.

## Features

- Parallel first replies, then turn-taking discussion rounds
- Multiple conversations, each with its own history and files
- Sending while the models are still replying; they catch up on everything you sent
- An **Ask** button for each model, with a model picker beside it
- Likes and dislikes from you and from the models, plus `#12` links between messages
- PDF, CSV, text and image attachments
- Web search and page reading
- A folder per chat where the models read, create and update files
- Long-chat memory: automatic summaries and keyword retrieval of older messages
- Light and dark mode

## How it works

```mermaid
flowchart LR
  UI[React chat page] <-->|HTTP on localhost| API[Express server]
  API <--> DB[(SQLite)]
  API <--> Files[Chat folder]
  API --> Claude[claude CLI]
  API --> Codex[codex CLI]
  API --> Gemini[gemini CLI]
```

For each reply the server builds one prompt from the conversation, attachments and chat folder, runs that
model's command-line tool, and saves the answer. The page decides who speaks next.

### Engineering highlights

- **One interface over three different tools.** Each model is a small adapter in
  [`backend/councilors.js`](backend/councilors.js) that handles its own flags, images and output format.
- **File writing without file access.** Models never touch the disk. They put a marked block in their reply,
  and the server checks the name and type, keeps the write inside that chat's folder, blocks symlink
  escapes and saves the earlier version ([`backend/workspace.js`](backend/workspace.js)).
- **Bounded context.** Older messages are summarized once by a small model and cached. Each prompt carries
  the summaries, the older passages that match the current topic, and the recent messages
  ([`backend/memory.js`](backend/memory.js)).
- **Locked-down local server.** It listens on 127.0.0.1, accepts only the chat page's origin and JSON
  posts, starts tools without a shell, and passes each tool only its own provider's API key.
- **Tested.** `node:test` covers access checks, reactions, attachments, database migration, file safety and
  memory, using stand-in models so tests cost nothing.

## Getting started

You need:

- Node.js 20.19 or newer
- [Claude Code](https://claude.com/claude-code) (`claude`), signed in
- [Codex CLI](https://github.com/openai/codex) (`codex`), signed in
- A `gemini` command with `GEMINI_API_KEY` set. It must accept `--web`, `--model <name>`,
  `--image <file>` and a prompt as its last argument. If yours differs, adjust `backend/councilors.js`.

Start the backend:

```sh
cd backend && npm install && npm start
```

Start the frontend in a second terminal:

```sh
cd frontend && npm install && npm start
```

Open http://localhost:3000. Run the tests with `cd backend && npm test`.

On macOS, `AI Council.command` starts both with a double-click. It works from wherever the project is, also through a link to it.

## Using it

- A message goes to all three unless you pick one under **Send to**.
- **Rounds** sets how many times they respond to each other (default 1). The discussion ends early when
  they all pass.
- An **Ask** button gets only that model, sends it anything you have typed and ends the remaining rounds.
- The menu beside each **Ask** button picks that model's version. **default** leaves it to the tool.
- Keep the page open while they talk, because the page runs the turns.

## Files and memory

- **Attachments:** `.pdf`, `.csv`, `.tsv`, `.txt`, `.md` and images, up to 5 files of 15 MB each per
  message. PDF text is extracted (no OCR for scanned pages) and capped at 100,000 characters per file.
- **Shared folder (optional):** put `COUNCIL_SHARED=/path/to/folder` in a `.env` file at the project root and
  every chat can read that folder, without changing it. Each reply gets the list of files and the text of the ones
  that match the discussion, including PDFs and Excel sheets; name an image to show it. Hidden files are skipped.
  Whatever is read is sent to the provider of the model you ask.
- **Chat folder:** `~/AI Council Files/chat-<number>` (change it with `COUNCIL_FILES`). The models can read it and write text files there, and
  their replies link to them. Earlier versions are kept in `.history`.
- **Long chats:** older messages are summarized in blocks of 40 by Claude Haiku, in the background.
  The newest 40 messages and your short messages are sent whole. Summaries can lose detail.

## Privacy, cost and limits

- History stays in a local database that git ignores. Chat folders are outside the repository.
- **Your messages and files are sent to the model providers** you ask. Summaries are made by Anthropic's
  model. Do not put secrets in a chat.
- Every reply and summary is a model call and may use paid quota.
- Web pages and files can contain text written to steer a model. The models are told to treat them as data,
  and their file and command tools are off where the CLI allows it, but that is not a guarantee.
- The models cannot read pages behind a login or click around a site. Gemini search needs search quota on
  your key; without it, it can still open URLs.
