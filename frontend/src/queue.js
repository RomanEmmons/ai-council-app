// One reply at a time per councilor per chat. A message sent while a councilor is
// still replying waits for that reply to finish. If several pile up, only the
// newest is answered, and that answer reads all of them.
const tails = new Map();
const newest = new Map();

export function enqueue(key, run) {
  const ticket = {};
  newest.set(key, ticket);
  const waited = tails.has(key);
  const result = (tails.get(key) || Promise.resolve()).then(() => (newest.get(key) === ticket ? run(waited) : false));
  const tail = result.catch(() => {}).then(() => { if (tails.get(key) === tail) tails.delete(key); });
  tails.set(key, tail);
  return result;
}

// Drops whatever is still waiting. A reply already running finishes.
export function cancel(key) {
  newest.delete(key);
}
