/**
 * Resilient Lavalink connection layer for Shoukaku 4.x (the library underneath Kazagumo).
 *
 * Why this exists: a self-hosted Lavalink on Render Free restarts or sleeps now and
 * then, and a cold start takes 1-3 minutes. Shoukaku's built-in retry is a FIXED
 * delay with a small retry count, and after it gives up the node is removed for good.
 * This module adds:
 *
 *   1. Exponential backoff with jitter between connection attempts. Shoukaku reads
 *      `options.reconnectInterval` (in SECONDS) right after emitting `reconnecting`,
 *      so we overwrite it from that listener.
 *   2. A "never give up" re-arm for the nodes you list in `persistent`: when Shoukaku
 *      finally emits `disconnect`, we wait and try again, forever.
 *   3. `error`, `reconnecting`, `close`, `ready` and `disconnect` listeners. The
 *      `error` listener is not optional: EventEmitter throws on an `error` event
 *      with no listener, which would crash the whole bot.
 *
 * Two Shoukaku 4.3.0 quirks this module works around:
 *   - `disconnect` is only emitted on the Node, not on the manager (the typings say
 *     otherwise), so we wrap `addNode` to attach a per-node listener.
 *   - Node#connect() never clears its last connection error. If attempt 1 fails and
 *     attempt 2 succeeds (the normal case when Render is restarting), Shoukaku still
 *     throws the connection away, emits `disconnect` and deletes the node, so the bot
 *     never reconnects without a redeploy. We detect that and reconnect immediately.
 */

const toNumber = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Delay in seconds for a 0-based attempt number: base * factor^attempt, capped, with +/- jitter. */
export function backoffSeconds(attempt, { baseDelayMs, maxDelayMs, factor, jitter }) {
  const raw = Math.min(maxDelayMs, baseDelayMs * factor ** attempt);
  const spread = raw * jitter;
  const ms = raw - spread + Math.random() * spread * 2;
  return Math.max(0.5, ms / 1000);
}

/**
 * Builds the self-hosted node definition from environment variables, or returns
 * null when LAVALINK_HOST is not set.
 *
 *   LAVALINK_HOST      nilou-lavalink.onrender.com   (no scheme, no port)
 *   LAVALINK_PORT      443                           (default: 443 if secure, else 2333)
 *   LAVALINK_SECURE    true                          ("false" for plain ws:// to localhost)
 *   LAVALINK_PASSWORD  <same value as the Render service>
 *   LAVALINK_NODE_NAME render-lavalink               (optional)
 */
export function selfHostedNode(env = process.env) {
  const host = (env.LAVALINK_HOST || "").replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, "").trim();
  if (!host) return null;
  const secure = String(env.LAVALINK_SECURE ?? "true").toLowerCase() !== "false";
  const port = env.LAVALINK_PORT || (secure ? "443" : "2333");
  return {
    name: env.LAVALINK_NODE_NAME || "render-lavalink",
    url: `${host}:${port}`,
    auth: env.LAVALINK_PASSWORD || "",
    secure,
  };
}

/**
 * Shoukaku options (the 4th argument of `new Kazagumo(...)`).
 * Units matter: in Shoukaku 4.x `reconnectInterval`, `restTimeout`, `resumeTimeout`
 * and `voiceConnectionTimeout` are all in SECONDS.
 */
export function shoukakuOptions(env = process.env, { preferNode } = {}) {
  return {
    // Use `preferNode` (your self-hosted server) whenever it is connected; otherwise
    // fall back to Shoukaku's default: the connected node with the lowest load.
    nodeResolver: (nodes) => {
      const connected = [...nodes.values()].filter((node) => node.state === 1 /* CONNECTED */);
      return connected.find((node) => node.name === preferNode) ?? connected.sort((a, b) => a.penalties - b.penalties)[0];
    },
    // Bot's socket drops but Lavalink stays up: Lavalink keeps the players for
    // `resumeTimeout` seconds and the bot re-attaches to the same session.
    resume: true,
    resumeTimeout: toNumber(env.LAVALINK_RESUME_TIMEOUT_S, 60),
    // Lavalink itself restarted (Render redeploy / spin-up): re-send each player's
    // track, position and volume to the new session.
    resumeByLibrary: true,
    // Fast in-place retries. The delay is replaced by superviseLavalink() with a
    // backoff; this value is only the fallback if that listener is not installed.
    reconnectTries: toNumber(env.LAVALINK_RECONNECT_TRIES, 8),
    reconnectInterval: 5,
    restTimeout: toNumber(env.LAVALINK_REST_TIMEOUT_S, 45),
    // Off on purpose: Shoukaku's `disconnect` also fires for the false alarm described
    // above, which would shuffle players to another node for no reason. The supervisor
    // moves players itself, and only when it really gives up on a node.
    moveOnDisconnect: false,
  };
}

/**
 * Installs reconnect/backoff handling on a Shoukaku instance.
 * Call it once, right after `new Kazagumo(...)` (before the client is ready), as
 * `superviseLavalink(client.manager.shoukaku, { persistent: ["render-lavalink"] })`.
 *
 * @param {import("shoukaku").Shoukaku} shoukaku
 * @param {object}   [opts]
 * @param {string[]} [opts.persistent=[]]   node names to retry forever after Shoukaku gives up
 * @param {number}   [opts.baseDelayMs=2000]  first retry delay
 * @param {number}   [opts.maxDelayMs=60000]  backoff ceiling
 * @param {number}   [opts.factor=2]          multiplier per attempt
 * @param {number}   [opts.jitter=0.25]       +/- fraction of random spread (avoids thundering herds)
 * @param {number}   [opts.rearmDelayMs=60000] pause between retry rounds for persistent nodes
 * @param {boolean}  [opts.movePlayers=true]  on a real give-up, move players to another connected node
 * @param {(name: string, resumed: boolean) => void} [opts.onReady]
 * @param {(name: string, movedPlayers: number) => void} [opts.onLost]
 * @param {Pick<Console, "info" | "warn" | "error">} [opts.log=console]
 * @returns {{ stop(): void }}
 */
export function superviseLavalink(shoukaku, opts = {}) {
  const {
    persistent = [],
    baseDelayMs = toNumber(process.env.LAVALINK_BACKOFF_BASE_MS, 2000),
    maxDelayMs = toNumber(process.env.LAVALINK_BACKOFF_MAX_MS, 60000),
    factor = 2,
    jitter = 0.25,
    rearmDelayMs = 60000,
    movePlayers = true,
    onReady,
    onLost,
    log = console,
  } = opts;
  const backoff = { baseDelayMs, maxDelayMs, factor, jitter };
  const keepAlive = new Set(persistent);
  const reconnectTimers = new Map();
  const watched = new WeakSet();
  let stopped = false;

  // ── Manager-level events ────────────────────────────────────────────────────
  // REQUIRED: without an `error` listener Node throws and the bot process dies.
  shoukaku.on("error", (name, error) => {
    log.error(`[Lavalink:${name}] error: ${error?.message ?? error}`);
  });

  shoukaku.on("reconnecting", (name, triesLeft) => {
    const total = shoukaku.options.reconnectTries;
    const attempt = total - triesLeft; // 0-based index of the attempt that just failed
    const delaySeconds = backoffSeconds(attempt, backoff);
    // Shoukaku sleeps for `reconnectInterval` seconds immediately after this emit.
    shoukaku.options.reconnectInterval = delaySeconds;
    log.warn(`[Lavalink:${name}] unreachable - retry ${attempt + 1}/${total} in ${delaySeconds.toFixed(1)}s`);
  });

  shoukaku.on("close", (name, code, reason) => {
    log.warn(`[Lavalink:${name}] socket closed (code ${code}${reason ? `, ${reason}` : ""})`);
  });

  shoukaku.on("ready", (name, lavalinkResumed, libraryResumed) => {
    const timer = reconnectTimers.get(name);
    if (timer) {
      clearTimeout(timer);
      reconnectTimers.delete(name);
    }
    const how = lavalinkResumed ? "session resumed" : libraryResumed ? "players re-sent by the library" : "fresh session";
    log.info(`[Lavalink:${name}] connected (${how})`);
    onReady?.(name, Boolean(lavalinkResumed));
  });

  // ── Node-level `disconnect` ─────────────────────────────────────────────────
  // Shoukaku has already removed the node from `shoukaku.nodes` when this fires.
  const scheduleReconnect = (node, delayMs, reason) => {
    if (stopped || reconnectTimers.has(node.name)) return;
    log.warn(`[Lavalink:${node.name}] ${reason} - reconnecting in ${(delayMs / 1000).toFixed(1)}s`);
    const timer = setTimeout(() => {
      reconnectTimers.delete(node.name);
      if (stopped) return;
      shoukaku.nodes.set(node.name, node); // put it back so it is eligible again once connected
      node.connect().catch((error) => {
        // connect() rejects after emitting `disconnect`, which schedules the next round.
        log.warn(`[Lavalink:${node.name}] retry round failed: ${error?.message ?? error}`);
      });
    }, delayMs);
    reconnectTimers.set(node.name, timer);
  };

  const withJitter = (ms) => ms * (1 - jitter + Math.random() * jitter * 2);

  const watch = (node) => {
    if (!node || watched.has(node)) return;
    watched.add(node);
    node.on("disconnect", async () => {
      if (stopped) return;
      const tries = shoukaku.options.reconnectTries;
      // A successful handshake resets node.reconnects to 0; a real give-up leaves it at `tries`.
      if (node.reconnects < tries) {
        scheduleReconnect(node, withJitter(1000), "connected after earlier failures but Shoukaku discarded it");
        return;
      }
      let moved = 0;
      if (movePlayers) moved = await node.movePlayers().catch(() => 0);
      log.error(`[Lavalink:${node.name}] gave up after ${tries} tries (${moved} player(s) moved to another node)`);
      onLost?.(node.name, moved);
      if (keepAlive.has(node.name)) {
        scheduleReconnect(node, withJitter(rearmDelayMs), "still down, starting another retry round");
      }
    });
  };

  // Shoukaku's connector calls `manager.addNode()` for you when the Discord client
  // becomes ready. Wrapping it lets us watch every node, including those.
  const originalAddNode = shoukaku.addNode.bind(shoukaku);
  shoukaku.addNode = (nodeOptions) => {
    originalAddNode(nodeOptions);
    watch(shoukaku.nodes.get(nodeOptions.name));
  };
  for (const node of shoukaku.nodes.values()) watch(node); // nodes added before we were installed

  return {
    stop() {
      stopped = true;
      for (const timer of reconnectTimers.values()) clearTimeout(timer);
      reconnectTimers.clear();
      shoukaku.addNode = originalAddNode;
    },
  };
}

const SEARCH_PREFIX = { youtube: "ytsearch:", youtube_music: "ytmsearch:", soundcloud: "scsearch:" };

/**
 * Call this when a search came back with 0 tracks. Kazagumo reports a failed load and
 * an empty result the same way ("0 tracks"), so this asks Lavalink for the same
 * identifier again and logs what it really said: `loadType` plus, for an error, the
 * exception message (youtube-source lists every client's error, e.g. "Sign in to
 * confirm you're not a bot"). Never throws; costs one extra request, only on failures.
 *
 *   if (!result?.tracks?.length) explainEmptySearch(player.shoukaku?.node, query, type);
 *
 * @param {import("shoukaku").Node | undefined} node
 * @param {string} query   exactly what the user typed (a URL or search text)
 * @param {string} engine  Kazagumo engine name, e.g. "youtube_music", "youtube", "soundcloud"
 */
export async function explainEmptySearch(node, query, engine, log = console) {
  if (!node?.rest?.resolve) return;
  const identifier = /^https?:\/\//i.test(query) ? query : `${SEARCH_PREFIX[engine] ?? `${engine}:`}${query}`;
  try {
    const res = await node.rest.resolve(identifier);
    if (!res) {
      log.warn(`[Lavalink:${node.name}] "${identifier}" -> no response from Lavalink`);
    } else if (res.loadType === "error") {
      const d = res.data ?? {};
      log.warn(`[Lavalink:${node.name}] "${identifier}" -> ERROR (${d.severity}): ${d.message}${d.cause ? ` | cause: ${d.cause}` : ""}`);
      // youtube-source puts each client's failure in the stack trace as "Client [WEB] failed: ..."
      const lines = String(d.causeStackTrace ?? "").split("\n").map((l) => l.trim());
      for (const line of lines.filter((l) => /^Client \[/.test(l) || /^Caused by:/.test(l)).slice(0, 8)) {
        log.warn(`[Lavalink:${node.name}]    ${line.slice(0, 220)}`);
      }
    } else {
      log.warn(`[Lavalink:${node.name}] "${identifier}" -> ${res.loadType} (Lavalink reported no error, just nothing found)`);
    }
  } catch (error) {
    log.warn(`[Lavalink:${node.name}] "${identifier}" -> request failed: ${error?.message ?? error}`);
  }
}
