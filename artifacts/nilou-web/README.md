# Nilou dashboard

The new homepage and dashboard for the Nilou bot. It is plain HTML, CSS and JavaScript, so there is nothing to build. The bot's own web server (`artifacts/discord-bot/src/index.js`) serves it and handles Discord login.

## Setup (3 steps)

1. **Add the login redirect in Discord.** Open the [Discord Developer Portal](https://discord.com/developers/applications), pick the Nilou application, go to **OAuth2**, and under **Redirects** add:

   `https://YOUR-SITE/auth/callback`

   (Use the exact address people visit, with `https://`.)

2. **Add two environment variables** where the bot runs (Replit Secrets, or your host's settings):

   | Variable | Value |
   | --- | --- |
   | `DISCORD_CLIENT_SECRET` | OAuth2 → **Client Secret** from the same page |
   | `DASHBOARD_URL` | `https://YOUR-SITE` (no trailing slash) |

3. **Restart the bot.** Open your site and press **Log in with Discord**.

Optional variables:

| Variable | What it does |
| --- | --- |
| `DISCORD_CLIENT_ID` | Only needed if the bot's application ID can't be detected. |
| `DASHBOARD_INVITE_PERMISSIONS` | Permissions number used by the "Add Nilou" links. Defaults to `8` (Administrator). |

## The homepage

Scrolling flies the camera through five scenes (stage, features, commands, dashboard, log in). Nilou's portrait (`assets/nilou.jpg`) sits in an arch on top and zooms in and out as you scroll.

- **Phones and "Simple view".** Screens up to 760px wide get a plain page whose sections zoom in as they arrive. People whose device asks for reduced motion start on the plain page too, with a "Turn on 3D scroll" button. The choice is remembered in the browser.
- **Security headers.** Nothing outside your own site is allowed by `securityHeaders` in `artifacts/discord-bot/src/dashboard/index.js` (aside from Google Fonts and Discord OAuth form actions).

## Font and logo

- The font is the Genshin Impact font (HYWenHei), cut down to Latin letters, numbers and punctuation (19 KB) in `assets/fonts/genshin.woff`. It has one weight, so every heading, button and paragraph uses it. Text in other scripts falls back to the system font.
- The logo is the round Nilou portrait in `assets/logo.webp` (also used for the favicon, `assets/favicon.png`, and the home-screen icon, `assets/apple-touch-icon.png`). Replace those files to change it.

## Who can open a server's dashboard

- Only people who log in with Discord.
- Only servers where they are the owner or have **Manage Server** (or Administrator).
- The bot checks this again with Discord on every request, so removing someone's permission takes effect within seconds.
- Channels a person picks must belong to that server, and for anything Nilou posts, the person must be able to post in that channel themselves.

The old open API (`/api/support`, `/api/guilds`, `/api/stats`, ...) is no longer reachable from outside the bot.

## Things to know

- Logins are kept in the bot's memory, so everyone has to log in again after the bot restarts. Nothing about a login is written to disk.
- The old dashboard in `artifacts/dashboard` is no longer used. It is only served if this folder is missing.
- Run the backend checks with `node --test artifacts/discord-bot/test/dashboard.test.mjs`.

## Files

```
index.html          page shell
css/                base.css (colours, buttons), landing.css (3D homepage), app.css (dashboard)
js/main.js          router and startup
js/landing.js       scroll-driven 3D homepage
js/model.js         Nilou's 3D model (Sketchfab embed and its camera)
js/water.js         WebGL water in the background
js/app.js           server picker and settings pages
js/lib.js           small helpers (DOM, API calls, toasts)
assets/             logo, favicon, portrait (nilou.jpg) and the font
```
