# Lavalink v4 on Render Free (for Nilou)

One Docker container: **Lavalink 4.2.2** + **youtube-source 1.18.2**, with nginx in front so
UptimeRobot has a health URL to ping. Lavalink 4.2+ is required: Discord's voice E2EE (DAVE)
is only supported from 4.2.0 on, and Shoukaku 4.3 (already in this repo) sends the `channelId`
it needs.

## Files

| File | What it does |
| --- | --- |
| `Dockerfile` | Java 21 JRE (glibc), downloads `Lavalink.jar`, installs nginx, caps the JVM heap at 256 MB |
| `application.yml` | Lavalink config: password from env, `server.port: ${PORT:2333}`, `youtube: false`, youtube-source plugin |
| `nginx.conf.template` | Listens on Render's `$PORT`; `/` and `/healthz` health endpoints; proxies everything else (REST + WebSocket) to Lavalink |
| `entrypoint.sh` | Renders the nginx config, starts nginx and Lavalink, exits if either dies so Render restarts the container |

```
Discord bot --wss--> Render (TLS, 443) --> nginx :$PORT (10000) --+--> /          200 "ok"                (liveness)
UptimeRobot --https->                                             +--> /healthz   Lavalink GET /version  (200 "4.2.2", else 502)
                                                                  +--> /*         Lavalink 127.0.0.1:2334 (REST /v4/*, WebSocket)
```

Why nginx: Lavalink has no unauthenticated endpoint (`GET /version` answers 401 without the
password) and UptimeRobot's free plan cannot send custom headers. nginx answers `/` itself and
adds the password header for `/healthz`, so the password never leaves the container.

## Environment variables

### Render service (Lavalink)

| Variable | Required | Value |
| --- | --- | --- |
| `LAVALINK_PASSWORD` | yes | Long random string. Generate with `openssl rand -hex 24`. Must not contain `"`, `\` or `$`. |
| `PORT` | no | Set by Render (10000). Do not set it yourself. |
| `JAVA_OPTS` | no | Overrides the JVM flags baked into the Dockerfile (default below) |
| `YOUTUBE_PLUGIN_VERSION` | no | Overrides the plugin version in `application.yml` (default `1.18.2`) |
| `PLUGINS_YOUTUBE_OAUTH_ENABLED` | no | `true` to log in to YouTube (see "YouTube blocking") |
| `PLUGINS_YOUTUBE_OAUTH_REFRESHTOKEN` | no | Refresh token printed in the logs after the first login |
| `LAVALINK_INTERNAL_PORT` | no | Private Lavalink port behind nginx (default 2334) |

Default `JAVA_OPTS`:
`-Xms64M -Xmx256M -XX:MaxMetaspaceSize=96M -XX:MaxDirectMemorySize=48M -XX:ReservedCodeCacheSize=32M -Xss512k -XX:+UseSerialGC -XX:+ExitOnOutOfMemoryError -Djava.security.egd=file:/dev/./urandom`

### Bot service (Nilou)

| Variable | Example | Notes |
| --- | --- | --- |
| `LAVALINK_HOST` | `nilou-lavalink.onrender.com` | Host only: no `https://`, no port |
| `LAVALINK_PASSWORD` | same as the Lavalink service | |
| `LAVALINK_PORT` | `443` | Default is 443 when secure |
| `LAVALINK_SECURE` | `true` | `false` only for a plain `ws://` server |
| `LAVALINK_NODE_NAME` | `render-lavalink` | Optional |
| `LAVALINK_RECONNECT_TRIES` | `8` | Optional. Attempts per retry round (default 8) |
| `LAVALINK_BACKOFF_BASE_MS` | `2000` | Optional. First retry delay (default 2000) |
| `LAVALINK_BACKOFF_MAX_MS` | `60000` | Optional. Backoff ceiling (default 60000) |
| `LAVALINK_RESUME_TIMEOUT_S` | `60` | Optional. How long Lavalink keeps a dropped session |
| `LAVALINK_REST_TIMEOUT_S` | `45` | Optional. REST timeout in seconds |

## Setup

### 1. Add the files to your repo
From the repo root: `git apply nilou-lavalink-render.patch`, then commit and push. (Or copy
`render-lavalink/` and `artifacts/discord-bot/src/utils/lavalinkSupervisor.js` by hand and make
the small edit to `artifacts/discord-bot/src/index.js`.)

### 2. Create the Render service
Use the Render account that will host Lavalink (a separate account from the bot keeps its 750
free hours separate).

1. Dashboard > **New +** > **Web Service** > **Build and deploy from a Git repository**, pick `raidenfx0/nilou`.
2. Name: `nilou-lavalink` (this becomes `nilou-lavalink.onrender.com`).
3. **Language:** Docker. **Root Directory:** `render-lavalink`. **Instance Type:** Free.
4. **Environment Variables:** add `LAVALINK_PASSWORD`.
5. Open **Advanced** and set **Health Check Path** to `/`.
6. **Create Web Service.** The first build takes a few minutes.

Keep the health check on `/`, not `/healthz`. `/` is answered by nginx the moment the container
starts, while Lavalink needs a minute or more to boot on the free instance's 0.1 CPU. Pointing
Render's check at `/healthz` could trigger restart loops during boot.

### 3. Verify the server
```
curl https://nilou-lavalink.onrender.com/healthz
# 4.2.2

curl -s -H "Authorization: <your password>" https://nilou-lavalink.onrender.com/v4/info
# JSON listing "youtube" among sourceManagers and youtube-plugin 1.18.2 under plugins
```
If `/healthz` returns 502, Lavalink is still booting. Wait a minute and retry.

### 4. Keep it awake with UptimeRobot
1. Sign up at uptimerobot.com (free plan: 50 monitors, 5-minute interval).
2. **Add New Monitor**, type **HTTP(s)**.
3. URL: `https://nilou-lavalink.onrender.com/healthz`
4. Monitoring interval: **5 minutes** (the free plan's fixed interval).
5. Add yourself as an alert contact, then **Create Monitor**.

Render spins a Free web service down after 15 minutes without inbound traffic. A request every
5 minutes keeps it up. `/healthz` also tells you when Lavalink itself is down (502), not just
nginx. Pinging `https://nilou-lavalink.onrender.com/` works too and only checks nginx.
If your use is commercial, check UptimeRobot's current terms for the free plan.

### 5. Point the bot at it
On the bot's service, add `LAVALINK_HOST`, `LAVALINK_PASSWORD` (same value) and optionally the
rest from the table above, then redeploy the bot once. After that, Lavalink restarts and network
drops are handled by the reconnect logic and need no redeploy.

### 6. Check it works end to end
Bot logs should show `[Lavalink:render-lavalink] connected (fresh session)`. Then play a
**SoundCloud** link first, since it needs no YouTube login, and confirm audio in a voice channel.

## Render's 750 free instance hours

- Render gives each **workspace** 750 free instance hours per calendar month. Only running
  services use them; spun-down services don't. When they run out, Render suspends all of that
  workspace's free web services until the 1st of the next month.
- An always-awake service uses 24 h/day: 720 h in a 30-day month, 744 h in a 31-day month. One
  service fits in 750 h with almost no slack.
- Two always-awake free services in the same workspace need about 1,488 h and hit the cap around
  day 15. That is why Lavalink should live in its own account or workspace.
- Check usage in the workspace's billing/usage page in the Render Dashboard (look for "Free
  instance hours"). A rough self-check: hours used is about 24 x days since the 1st.
- Hours don't roll over. UptimeRobot pings count as ordinary inbound traffic.

## Memory and CPU

Render Free is **512 MB RAM and 0.1 CPU** for the whole container. `-Xmx512M` would let the heap
alone fill the instance, so the Dockerfile caps the heap at 256M and gives metaspace (96M),
direct buffers (48M) and the code cache (32M) their own ceilings. Measured locally: about 230 MB
resident at idle (Lavalink) plus about 13 MB for nginx. `-XX:+ExitOnOutOfMemoryError` makes a
Java out-of-memory a clean exit, so Render restarts the container instead of leaving a broken
JVM behind nginx.

0.1 CPU is enough for a few simultaneous players at most. `opusEncodingQuality` is set to 5 to
save CPU. Expect audio stutter if you push it.

## YouTube blocking

Render's IPs are datacenter IPs, and YouTube often answers them with "Sign in to confirm you're
not a bot". The config lists clients that work without a poToken first (`ANDROID_VR`,
`TVHTML5_SIMPLY`). If playback still fails:

1. Set `PLUGINS_YOUTUBE_OAUTH_ENABLED=true` on the Render service and redeploy.
2. Read the logs: Lavalink prints a Google device-login URL and code. Sign in with a
   **throwaway Google account** (the youtube-source authors warn OAuth accounts can be banned).
3. Copy the refresh token from the logs into `PLUGINS_YOUTUBE_OAUTH_REFRESHTOKEN`, so it
   survives restarts (the filesystem is wiped on every spin-down).

With OAuth enabled, Lavalink contacts YouTube at startup, so a YouTube outage at boot can delay
startup. See https://github.com/lavalink-devs/youtube-source for poToken and other options.

### Keep both `MUSIC` and `TV` in the clients list

Each youtube-source client does a different job, so the list in `application.yml` needs both:

| Client | Can do | Why it must stay |
| --- | --- | --- |
| `MUSIC` | search only | The only client behind `ytmsearch:`. The bot's default engine is YouTube Music, so without it **every default search returns 0 tracks**. |
| `TV` | playback only, and the only client that supports OAuth | OAuth does nothing unless `TV` is listed (Lavalink warns "OAuth has been enabled without registering any OAuth-compatible clients"). It has no search or video metadata, so it cannot replace `MUSIC`. |
| `ANDROID_VR`, `TVHTML5_SIMPLY`, `WEB`, `WEBEMBEDDED` | search/metadata and playback, no OAuth | Cover plain `ytsearch:` and direct video/playlist links. |

### Reading "0 tracks"

The bot cannot tell "YouTube blocked us" from "nothing matched". When `/music play` finds
nothing, it asks Lavalink why and prints the answer to the bot's console:

```
[Lavalink:render-lavalink] "ytmsearch:lofi beats" -> ERROR (SUSPICIOUS): Something went wrong...
[Lavalink:render-lavalink]    Client [ANDROID_VR] failed: ...
```

- `-> ERROR` followed by `Client [X] failed: ...` lines: Lavalink reached YouTube and each
  client was refused. That is blocking (sign-in or bot check). Finish the OAuth login above.
- `-> empty (Lavalink reported no error, just nothing found)`: no listed client can handle that
  request. For `ytmsearch:` this means `MUSIC` is missing from the clients list.
- `-> request failed` / `no response`: the bot cannot reach Lavalink; see the connection logs.

## Upgrading

- Lavalink: change `ARG LAVALINK_VERSION` in the `Dockerfile` (releases: github.com/lavalink-devs/Lavalink/releases).
- Plugin: set `YOUTUBE_PLUGIN_VERSION` in Render's Environment tab, or edit the default in `application.yml`.

## How the bot reconnects

`artifacts/discord-bot/src/utils/lavalinkSupervisor.js` wraps Shoukaku (under Kazagumo):

- `error`, `reconnecting`, `close`, `ready` listeners on the manager, and a `disconnect`
  listener on each node. The `error` listener is mandatory: an `error` event with no listener
  throws and kills the process.
- Exponential backoff with jitter between attempts (2 s, 4 s, 8 s ... capped at 60 s).
- The Render node is retried forever; after a retry round fails, it waits and starts another.
- `resume: true` plus `resumeByLibrary: true`: a dropped socket resumes the same Lavalink
  session, and a Lavalink restart gets each player's track and position re-sent.
- Fixes in your old config: in Shoukaku 4.x `reconnectInterval` and `restTimeout` are in
  **seconds**, so `5000` and `60000` meant 83 minutes and 16 hours.
- Works around a Shoukaku 4.3.0 bug: if a reconnect attempt fails and a later one succeeds,
  Shoukaku discards the good connection, emits `disconnect` and deletes the node, and the bot
  never reconnects. The supervisor detects this and reconnects at once.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| First connect after a long idle takes 1-3 minutes | Free instance spin-up (about a minute) plus Lavalink boot on 0.1 CPU. The bot keeps retrying. |
| `/healthz` is 502 right after a deploy | Lavalink still booting |
| Container restarts at startup with "LAVALINK_PASSWORD is not set" | Add the env var |
| Tracks load but won't play from YouTube | See "YouTube blocking" |
| `/music play` says "No melody found" / logs `0 tracks` for YouTube | Read the `[Lavalink:...] ... ->` line the bot now prints. `empty` = `MUSIC` missing from `clients`; `ERROR` = YouTube blocking, see "YouTube blocking" |
| Lavalink logs "OAuth has been enabled without registering any OAuth-compatible clients" | Add `TV` to `clients` (keep `MUSIC` too) |
| Bot logs `Unexpected server response: 401` | Passwords differ between the bot and the Lavalink service |
