import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Tooltip } from 'react-tooltip';

const api = axios.create({ baseURL: 'http://127.0.0.1:3001/api' });
const MEMBERS = ['Roman', 'codex', 'gemix', 'claude'];
const AI_MEMBERS = ['claude', 'codex', 'gemix'];
const toBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
// Turns "#12" into a link when message 12 is in this chat.
function linked(body, ids) {
  return body.split(/(#\d+)/).map((part, i) => {
    const id = Number(part.slice(1));
    if (i % 2 === 0 || !ids.has(id)) return part;
    return (
      <a key={i} className="ref" href={`#message-${id}`} onClick={(e) => { e.preventDefault(); jumpTo(id); }}>
        {part}
      </a>
    );
  });
}

function jumpTo(id) {
  const target = document.getElementById(`message-${id}`);
  if (!target) return;
  target.scrollIntoView({ block: 'center' });
  // Restarts the highlight if the same message is picked twice.
  target.classList.remove('found');
  void target.offsetWidth;
  target.classList.add('found');
}

const errorText = (err) => err.response?.data?.error || 'Cannot reach the backend. Is it running?';

export default function App() {
  const [member, setMember] = useState('Roman');
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [to, setTo] = useState('all');
  const [rounds, setRounds] = useState(1);
  const [discussing, setDiscussing] = useState(false);
  const stopped = useRef(false);
  const [uploads, setUploads] = useState([]);
  const [paths, setPaths] = useState('');
  const picker = useRef(null);
  const hasFiles = member === 'Roman' && (uploads.length > 0 || paths.trim() !== '');
  const [busy, setBusy] = useState([]);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const bottom = useRef(null);
  const following = useRef(true); // false while you are scrolled up reading
  const [conversations, setConversations] = useState([]);
  const [chat, setChat] = useState(() => Number(localStorage.getItem('chat')) || null);
  const shown = useRef(chat);
  const [renaming, setRenaming] = useState(null); // { id, title } while a name is being typed
  const cancelled = useRef(false);
  const [theme, setTheme] = useState(() => (localStorage.getItem('theme') === 'light' ? 'light' : 'dark'));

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
    setError('');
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
    if (member !== 'Roman' || !list?.length) return;
    event.preventDefault();
    setUploads((current) => [...current, ...list]);
  }

  async function send(event) {
    event.preventDefault();
    if ((!draft.trim() && !hasFiles) || (member === 'Roman' && waiting)) return;
    following.current = true;
    const body = draft;
    const conversation = shown.current;
    setDraft('');
    setError('');
    let id;
    try {
      // axios sends a JSON content type, which the backend requires.
      const files = member !== 'Roman' ? [] : [
        ...(await Promise.all(uploads.map(async (f) => ({ name: f.name, data: await toBase64(f) })))),
        ...paths.split('\n').filter((p) => p.trim()).map((path) => ({ path })),
      ];
      ({ data: { id } } = await api.post('/messages', { author: member, body, files, conversation }));
      if (member === 'Roman') {
        setUploads([]);
        setPaths('');
        if (picker.current) picker.current.value = '';
      }
    } catch (err) {
      setDraft(body);
      setError(errorText(err));
      return;
    }
    refresh();
    // Only your own messages call the councilors. Each sees the chat up to this
    // message, so none of them reads another's answer first.
    if (member === 'Roman') discuss(to === 'all' ? AI_MEMBERS : [to], id, conversation);
  }

  // First replies run together and unseen by each other. Then the councilors
  // take turns reading the chat and answering, until all pass, the round limit
  // is reached, or Stop is pressed.
  // The replies stay in the chat the message was sent in, even if you switch.
  async function discuss(names, id, conversation) {
    stopped.current = false;
    setDiscussing(true);
    // A councilor you picked by name must answer; with all three, any may pass.
    const first = await Promise.all(names.map((name) => ask(name, { conversation, upTo: id, optional: names.length > 1 })));
    for (let round = 0; round < rounds && names.length > 1 && first.some(Boolean); round += 1) {
      let posted = 0;
      for (const name of names) {
        if (stopped.current) break;
        if (await ask(name, { conversation, discuss: true })) posted += 1;
      }
      if (stopped.current || !posted) break;
    }
    setDiscussing(false);
  }

  // Returns true when the councilor posted a message.
  async function ask(name, options = {}) {
    setBusy((b) => [...b, name]);
    try {
      const { data } = await api.post(`/ai/${name}`, options);
      return !data.passed;
    } catch (err) {
      const text = errorText(err);
      setError((current) => (current ? `${current}\n${text}` : text));
      return false;
    } finally {
      await refresh();
    }
  }

  const waiting = discussing || busy.length > 0;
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
        <div className="members" role="group" aria-label="Who you are posting as">
          <span>Post as</span>
          {MEMBERS.map((name) => (
            <button key={name} className={`chip ${name}`} aria-pressed={member === name} onClick={() => setMember(name)}>
              {name}
            </button>
          ))}
        </div>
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
              <span>#{m.id}</span>
              <strong>{m.author}</strong>
              <span>{new Date(m.created_at).toLocaleString()}</span>
              <span>{m.source === 'cli' ? 'from CLI' : 'typed'}</span>
            </div>
            <p>{linked(m.body, ids)}</p>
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
        {error && <p className="error" role="alert">{error}</p>}
        <div className="ask">
          {AI_MEMBERS.map((name) => (
            <button key={name} className={`chip ${name}`} disabled={discussing || busy.includes(name) || !messages.length} onClick={() => { setError(''); ask(name, { conversation: chat }); }}>
              {busy.includes(name) ? `${name} is thinking…` : `Ask ${name}`}
            </button>
          ))}
        </div>
        {member === 'Roman' && (
          <label className="to">
            Send to{' '}
            <select value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="all">all three</option>
              {AI_MEMBERS.map((name) => <option key={name} value={name}>only {name}</option>)}
            </select>
            {to === 'all' && (
              <>
                {' '}Discussion rounds{' '}
                <select value={rounds} onChange={(e) => setRounds(Number(e.target.value))}>
                  {[0, 1, 2, 3, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </>
            )}
            {discussing && (
              <>
                {' '}
                <button type="button" onClick={() => { stopped.current = true; }}>Stop discussion</button>
              </>
            )}
          </label>
        )}
        {member === 'Roman' && (
          <div className="attach">
            <input
              ref={picker}
              type="file"
              multiple
              accept=".pdf,.csv,.tsv,.txt,.md,.png,.jpg,.jpeg,.gif,.webp"
              aria-label="Attach files"
              onChange={(e) => { addFiles(e, [...e.target.files]); e.target.value = ''; }}
            />
            {uploads.map((file, i) => (
              <button type="button" key={i} title="Remove" onClick={() => setUploads(uploads.filter((_, j) => j !== i))}>
                {file.name} ✕
              </button>
            ))}
            <textarea
              aria-label="File paths"
              rows={1}
              value={paths}
              placeholder="Or paste file paths, one per line"
              onChange={(e) => setPaths(e.target.value)}
            />
          </div>
        )}
        <form onSubmit={send}>
          <textarea
            aria-label="Message"
            rows={2}
            value={draft}
            placeholder={`Message as ${member} (Enter sends, Shift+Enter for a new line)`}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => addFiles(e, [...e.clipboardData.files])}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
            }}
          />
          <button type="submit" disabled={(!draft.trim() && !hasFiles) || (member === 'Roman' && waiting)}>Send</button>
        </form>
      </footer>
      <Tooltip id="who" />
    </div>
    </div>
  );
}
