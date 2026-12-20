import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Tooltip } from 'react-tooltip';
import { enqueue, cancel } from './queue';

const api = axios.create({ baseURL: 'http://127.0.0.1:3001/api' });
const member = 'Roman'; // the person using this page
const AI_MEMBERS = ['claude', 'codex', 'gemix'];
const toBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
// Turns web addresses, saved-file links and "#12" (a message in this chat) into links.
const LINKS = /(\[[^\]\n]+\]\((?:file:|https?:\/\/)[^)\s]+\)|https?:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?*`]|#\d+)/;
function linked(body, ids, chat) {
  const outside = (key, href, text) => <a key={key} className="ref" href={href} target="_blank" rel="noreferrer">{text}</a>;
  return body.split(LINKS).map((part, i) => {
    if (i % 2 === 0) return part;
    const named = /^\[(.+)\]\((.+)\)$/.exec(part);
    if (named) {
      const [, text, target] = named;
      if (!target.startsWith('file:')) return outside(i, target, `${text} (${new URL(target).host})`);
      let name = target.slice(5);
      try { name = decodeURIComponent(name); } catch { /* not encoded */ }
      return outside(i, fileUrl(chat, name), text);
    }
    if (part.startsWith('http')) return outside(i, part, part);
    const id = Number(part.slice(1));
    if (!ids.has(id)) return part;
    return (
      <a key={i} className="ref" href={`#message-${id}`} onClick={(e) => { e.preventDefault(); jumpTo(id); }}>
        {part}
      </a>
    );
  });
}

const fileUrl = (chat, name) => `${api.defaults.baseURL}/files/${chat}/${encodeURIComponent(name)}`;

function jumpTo(id) {
  const target = document.getElementById(`message-${id}`);
  if (!target) return;
  target.scrollIntoView({ block: 'center' });
  // Restarts the highlight if the same message is picked twice.
  target.classList.remove('found');
  void target.offsetWidth;
  target.classList.add('found');
}

// The newest discussion in each chat. A newer message ends the older one's rounds.
const latest = new Map();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const shortTime = (value) => {
  const date = new Date(value);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString([], { ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
};

const errorText = (err) => err.response?.data?.error || 'Cannot reach the backend. Is it running?';

export default function App() {
  const [messages, setMessages] = useState([]);
  const [to, setTo] = useState('all');
  const [rounds, setRounds] = useState(1);
  const picker = useRef(null);
  const [busy, setBusy] = useState([]);
  const [offline, setOffline] = useState(false);
  const bottom = useRef(null);
  const following = useRef(true); // false while you are scrolled up reading
  const [conversations, setConversations] = useState([]);
  const [chat, setChat] = useState(() => Number(localStorage.getItem('chat')) || null);
  const shown = useRef(chat);
  const [renaming, setRenaming] = useState(null); // { id, title } while a name is being typed
  const cancelled = useRef(false);
  const [perChat, setPerChat] = useState({});
  const { draft = '', uploads = [], error = '', discussing = false } = perChat[chat] || {};
  const hasFiles = uploads.length > 0;

  // Changes one chat's own state. A function gets the current value.
  const put = (id, key, value) => setPerChat((all) => {
    const mine = all[id] || {};
    const empty = key === 'uploads' ? [] : '';
    return { ...all, [id]: { ...mine, [key]: typeof value === 'function' ? value(mine[key] ?? empty) : value } };
  });
  const setDraft = (value) => put(chat, 'draft', value);
  const setUploads = (value) => put(chat, 'uploads', value);
  const setError = (value) => put(shown.current, 'error', value);
  const [models, setModels] = useState({}); // choices per councilor
  const [chosen, setChosen] = useState(() => JSON.parse(localStorage.getItem('models') || '{}'));
  const [theme, setTheme] = useState(() => (localStorage.getItem('theme') === 'light' ? 'light' : 'dark'));

  useEffect(() => {
    api.get('/models').then(({ data }) => setModels(data.models)).catch(() => {});
  }, []);

  useEffect(() => {
    localStorage.setItem('models', JSON.stringify(chosen));
  }, [chosen]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);

  const refresh = useCallback(async () => {
    try {
      const { data: list } = await api.get('/conversations');
      setConversations(list.conversations);
      if (!list.conversations.some((c) => c.id === shown.current)) {
        shown.current = list.conversations[0].id;
        setChat(shown.current);
      }
      const asked = shown.current;
      const { data } = await api.get('/messages', { params: { conversation: asked } });
      // A slow answer for a chat you have left is dropped.
      if (asked !== shown.current) return;
      setMessages(data.messages);
      setBusy(data.busy);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [refresh]);

  function open(id) {
    if (id === shown.current) return;
    shown.current = id;
    following.current = true;
    setChat(id);
    setMessages([]);
    setBusy([]);
    if (picker.current) picker.current.value = '';
    refresh();
  }

  // Saves the typed name. An empty or unchanged one leaves the old name.
  async function rename() {
    const edit = renaming;
    setRenaming(null);
    if (!edit || cancelled.current) return;
    const title = edit.title.trim();
    if (!title || title === conversations.find((c) => c.id === edit.id)?.title) return;
    try {
      await api.post(`/conversations/${edit.id}`, { title });
    } catch (err) {
      setError(errorText(err));
    }
    refresh();
  }

  async function newChat() {
    try {
      const { data } = await api.post('/conversations', {});
      open(data.id);
    } catch (err) {
      setError(errorText(err));
    }
  }

  useEffect(() => {
    if (chat) localStorage.setItem('chat', String(chat));
  }, [chat]);

  // New messages pull the view down only when you are already at the bottom.
  useEffect(() => {
    if (following.current) bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  // Pasted screenshots and dropped files join whatever is already chosen.
  function addFiles(event, list) {
    if (!list?.length) return;
    event.preventDefault();
    setUploads((current) => [...current, ...list]);
  }

  // With no one named, the message goes to whoever "Send to" says.
  async function send(event, only) {
    event.preventDefault();
    if (!draft.trim() && !hasFiles) return;
    following.current = true;
    const body = draft;
    const conversation = shown.current;
    put(conversation, 'draft', '');
    put(conversation, 'error', '');
    let id;
    try {
      // axios sends a JSON content type, which the backend requires.
      const files = await Promise.all(uploads.map(async (f) => ({ name: f.name, data: await toBase64(f) })));
      ({ data: { id } } = await api.post('/messages', { author: member, body, files, conversation }));
      put(conversation, 'uploads', []);
      if (picker.current) picker.current.value = '';
    } catch (err) {
      put(conversation, 'draft', body);
      put(conversation, 'error', errorText(err));
      return;
    }
    refresh();
    // Each sees the chat up to this message, so none reads another's answer first.
    discuss(only ? [only] : to === 'all' ? AI_MEMBERS : [to], id, conversation);
  }

  // An Ask button gets that councilor alone: a typed message goes only to it, and
  // the others' waiting replies and remaining rounds are dropped.
  function askOnly(event, name) {
    AI_MEMBERS.filter((other) => other !== name).forEach((other) => cancel(`${chat}:${other}`));
    if (draft.trim() || hasFiles) return send(event, name);
    latest.set(chat, {});
    put(chat, 'discussing', false);
    setError('');
    return enqueue(`${chat}:${name}`, () => ask(name, { conversation: chat }));
  }

  // First replies run together and unseen by each other. Then the councilors
  // take turns reading the chat and answering, until all pass, the round limit
  // is reached, or Stop is pressed.
  // The replies stay in the chat the message was sent in, even if you switch.
  async function discuss(names, id, conversation) {
    const turn = {};
    latest.set(conversation, turn);
    const over = () => latest.get(conversation) !== turn;
    put(conversation, 'discussing', true);
    // A councilor you picked by name must answer; with all three, any may pass.
    // One that was still replying reads everything since, and must answer.
    const first = await Promise.all(names.map((name) => enqueue(`${conversation}:${name}`, (waited) => (
      ask(name, waited ? { conversation } : { conversation, upTo: id, optional: names.length > 1 })
    ))));
    for (let round = 0; round < rounds && names.length > 1 && first.some(Boolean) && !over(); round += 1) {
      let posted = 0;
      for (const name of names) {
        if (over()) break;
        if (await enqueue(`${conversation}:${name}`, () => !over() && ask(name, { conversation, discuss: true }))) posted += 1;
      }
      if (!posted) break;
    }
    if (latest.get(conversation) === turn) put(conversation, 'discussing', false);
  }

  // Returns true when the councilor posted a message.
  async function ask(name, options = {}) {
    const { conversation } = options;
    if (conversation === shown.current) setBusy((b) => [...b, name]);
    try {
      for (;;) {
        try {
          const { data } = await api.post(`/ai/${name}`, { ...options, model: models[name]?.includes(chosen[name]) ? chosen[name] : undefined });
          return !data.passed;
        } catch (err) {
          // Still replying to a request made before this page was loaded.
          if (err.response?.status !== 409) throw err;
          await pause(3000);
        }
      }
    } catch (err) {
      const text = errorText(err);
      put(conversation, 'error', (current) => (current ? `${current}\n${text}` : text));
      return false;
    } finally {
      await refresh();
    }
  }

  const ids = new Set(messages.map((m) => m.id));

  async function react(message, value) {
    const mine = value === 1 ? message.likes : message.dislikes;
    try {
      await api.post(`/messages/${message.id}/reaction`, { member, value: mine.includes(member) ? 0 : value });
    } catch (err) {
      setError(errorText(err));
    }
    refresh();
  }

  return (
    <div className="layout">
    <nav aria-label="Conversations">
      <button type="button" className="new" onClick={newChat}>+ New chat</button>
      {conversations.map((c) => (renaming?.id === c.id ? (
        <input
          key={c.id}
          autoFocus
          aria-label="Conversation name"
          maxLength={60}
          value={renaming.title}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === 'Escape') cancelled.current = true;
            if (e.key === 'Enter' || e.key === 'Escape') e.target.blur();
          }}
        />
      ) : (
        <button
          type="button"
          key={c.id}
          className="chat"
          aria-current={c.id === chat}
          title={c.id === chat ? 'Click to rename' : c.title}
          onClick={() => {
            if (c.id !== chat) return open(c.id);
            cancelled.current = false;
            setRenaming({ id: c.id, title: c.title });
          }}
        >
          {c.title}
        </button>
      )))}
    </nav>
    <div className="app">
      <header>
        <h1>AI Council</h1>
        <button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? '☀️ Light mode' : '🌙 Dark mode'}
        </button>
      </header>

      <main
        onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
          following.current = scrollHeight - scrollTop - clientHeight < 40;
        }}
      >
        {!messages.length && <p className="empty">Type a question, then ask a councilor to answer.</p>}
        {messages.map((m) => (
          <article key={m.id} id={`message-${m.id}`} className={m.author}>
            <div className="meta">
              {m.author !== member && <span className="avatar" aria-hidden="true">{m.author[0].toUpperCase()}</span>}
              <strong>{m.author === member ? 'You' : m.author}</strong>
              <span title={new Date(m.created_at).toLocaleString()}>{shortTime(m.created_at)}</span>
              <span className="number">#{m.id}</span>
            </div>
            <p>{linked(m.body, ids, chat)}</p>
            {m.files.map((f, i) => (f.mime ? (
              <a key={i} href={`${api.defaults.baseURL}/attachments/${f.id}/image`} target="_blank" rel="noreferrer">
                <img className="shot" src={`${api.defaults.baseURL}/attachments/${f.id}/image`} alt={f.name} />
              </a>
            ) : (
              <div className="file" key={i}>
                📎 {f.name} ({f.chars.toLocaleString()} characters{f.truncated ? ', cut off' : ''})
              </div>
            )))}
            <div className="reactions">
              {[[1, '👍', m.likes, 'like'], [-1, '👎', m.dislikes, 'dislike']].map(([value, icon, who, label]) => (
                <button
                  key={label}
                  aria-label={`${label} (${who.length})`}
                  aria-pressed={who.includes(member)}
                  data-tooltip-id="who"
                  data-tooltip-content={who.length ? `${who.length}: ${who.join(', ')}` : `No ${label}s yet`}
                  onClick={() => react(m, value)}
                >
                  {icon} {who.length}
                </button>
              ))}
            </div>
          </article>
        ))}
        <div ref={bottom} />
      </main>

      <footer
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); addFiles(e, [...e.dataTransfer.files]); }}
      >
        {offline && <p className="error">Cannot reach the backend. Is it running?</p>}
        {error && (
          <div className="error closable" role="alert">
            <span>{error}</span>
            <button type="button" aria-label="Close error" title="Close" onClick={() => setError('')}>✕</button>
          </div>
        )}
        <div className="toolbar">
          <div className="ask">
            {AI_MEMBERS.map((name) => (
              <span key={name} className={`picker ${name}`}>
                <button type="button" className="chip" disabled={!draft.trim() && !hasFiles && (busy.includes(name) || !messages.length)} onClick={(e) => askOnly(e, name)}>
                  {busy.includes(name) ? `${name} is thinking…` : `Ask ${name}`}
                </button>
                <select
                  aria-label={`Model for ${name}`}
                  title={`Model for ${name}`}
                  value={models[name]?.includes(chosen[name]) ? chosen[name] : ''}
                  onChange={(e) => setChosen((c) => ({ ...c, [name]: e.target.value }))}
                >
                  <option value="">default</option>
                  {(models[name] || []).map((model) => <option key={model} value={model}>{model.replace(/^(gemini|gpt)-/, '')}</option>)}
                </select>
              </span>
            ))}
          </div>
          <div className="options">
            <label>
              Send to{' '}
              <select value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="all">all three</option>
                {AI_MEMBERS.map((name) => <option key={name} value={name}>only {name}</option>)}
              </select>
            </label>
            {to === 'all' && (
              <label>
                Rounds{' '}
                <select value={rounds} onChange={(e) => setRounds(Number(e.target.value))}>
                  {[0, 1, 2, 3, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
            )}
          </div>
        </div>
        {uploads.length > 0 && (
          <div className="attached">
            {uploads.map((file, i) => (
              <button type="button" key={i} title="Remove" onClick={() => setUploads(uploads.filter((_, j) => j !== i))}>
                {file.name} ✕
              </button>
            ))}
          </div>
        )}
        <form onSubmit={send}>
          <label className="clip" title="Attach files">
            📎
            <input
              ref={picker}
              type="file"
              multiple
              accept=".pdf,.csv,.tsv,.txt,.md,.png,.jpg,.jpeg,.gif,.webp"
              aria-label="Attach files"
              onChange={(e) => { addFiles(e, [...e.target.files]); e.target.value = ''; }}
            />
          </label>
          <textarea
            aria-label="Message"
            rows={2}
            value={draft}
            placeholder="Message the council (Enter sends, Shift+Enter for a new line)"
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => addFiles(e, [...e.clipboardData.files])}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
            }}
          />
          <button type="submit" className="send" disabled={!draft.trim() && !hasFiles}>Send</button>
        </form>
      </footer>
      <Tooltip id="who" />
    </div>
    </div>
  );
}
