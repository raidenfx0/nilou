// Clickable command names.
//
// Discord turns </music play:123> into a tappable command, but it needs the
// command's id. We ask Discord once in a while and remember the answer; if that
// fails the text still works as a plain "/music play".

const ID_TTL_MS = 30 * 60_000;
const ID_RETRY_MS = 5 * 60_000;
const ID_WAIT_MS = 1_200; // never keep someone waiting for this
let idCache = { at: 0, ttl: 0, ids: new Map() };

export async function commandIds(client) {
  if (Date.now() - idCache.at < idCache.ttl) return idCache.ids;
  let timer;
  try {
    const found = await Promise.race([
      client.application.commands.fetch(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), ID_WAIT_MS);
      }),
    ]);
    idCache = { at: Date.now(), ttl: ID_TTL_MS, ids: new Map([...found.values()].map((c) => [c.name, c.id])) };
  } catch {
    idCache = { at: Date.now(), ttl: ID_RETRY_MS, ids: idCache.ids };
  } finally {
    clearTimeout(timer);
  }
  return idCache.ids;
}

/** For tests: forget everything that was remembered. */
export function resetCommandIds() {
  idCache = { at: 0, ttl: 0, ids: new Map() };
}

export function mention(path, ids) {
  const id = ids?.get(path.split(" ")[0]);
  return id ? `</${path}:${id}>` : `\`/${path}\``;
}
