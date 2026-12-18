import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Tooltip } from 'react-tooltip';

const api = axios.create({ baseURL: 'http://127.0.0.1:3001/api' });
const MEMBERS = ['Roman', 'codex', 'gemix', 'claude'];
const AI_MEMBERS = ['claude', 'codex', 'gemix'];
const errorText = (err) => err.response?.data?.error || 'Cannot reach the backend. Is it running?';

export default function App() {
  const [member, setMember] = useState('Roman');
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState([]);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const bottom = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const { data } = await api.get('/messages');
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

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  async function send(event) {
    event.preventDefault();
    if (!draft.trim()) return;
    try {
      // axios sends a JSON content type, which the backend requires.
      await api.post('/messages', { author: member, body: draft });
      setDraft('');
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
    refresh();
  }

  async function ask(name) {
    setBusy((b) => [...b, name]);
    setError('');
    try {
      await api.post(`/ai/${name}`, {});
    } catch (err) {
      setError(errorText(err));
    }
    refresh();
  }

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
    <div className="app">
      <header>
        <h1>AI Council</h1>
        <div className="members" role="group" aria-label="Who you are posting as">
          <span>Post as</span>
          {MEMBERS.map((name) => (
            <button key={name} className={`chip ${name}`} aria-pressed={member === name} onClick={() => setMember(name)}>
              {name}
            </button>
          ))}
        </div>
      </header>

      <main>
        {!messages.length && <p className="empty">Type a question, then ask a councilor to answer.</p>}
        {messages.map((m) => (
          <article key={m.id} className={m.author}>
            <div className="meta">
              <strong>{m.author}</strong>
              <span>{new Date(m.created_at).toLocaleString()}</span>
              <span>{m.source === 'cli' ? 'from CLI' : 'typed'}</span>
            </div>
            <p>{m.body}</p>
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

      <footer>
        {offline && <p className="error">Cannot reach the backend. Is it running?</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="ask">
          {AI_MEMBERS.map((name) => (
            <button key={name} className={`chip ${name}`} disabled={busy.includes(name) || !messages.length} onClick={() => ask(name)}>
              {busy.includes(name) ? `${name} is thinking…` : `Ask ${name}`}
            </button>
          ))}
        </div>
        <form onSubmit={send}>
          <textarea
            aria-label="Message"
            rows={3}
            value={draft}
            placeholder={`Message as ${member} (Enter sends, Shift+Enter for a new line)`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
            }}
          />
          <button type="submit" disabled={!draft.trim()}>Send</button>
        </form>
      </footer>
      <Tooltip id="who" />
    </div>
  );
}
