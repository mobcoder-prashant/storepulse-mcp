# StorePulse (working name)

An MCP connector that gives Claude App Store and Google Play intelligence: downloads, ratings, reviews, store visits, trends and crash debugging.

## What it can answer

- "How many installs does com.example.app have, and is it growing?"
- "Compare our app with these three competitors."
- "Why did our rating drop? Which version is getting the 1-star reviews?"
- "Show my real App Store downloads for the last 30 days by country." (owner)
- "How many people visited our Play store listing, and what's the conversion rate per channel?" (owner)
- "Did the last release raise our crash or ANR rate? What are the top crash clusters?" (owner)

## Tools

| Tool | Data | Needs account |
|---|---|---|
| `search_apps` | Search both stores | no |
| `get_app_details` | Installs (Play), rating, rating count, version, release notes | no |
| `compare_apps` | Side-by-side public metrics | no |
| `get_reviews` | Reviews + complaint themes, ratings per version, suspect versions | no |
| `get_top_charts` | Top free / paid / grossing | no |
| `track_app`, `refresh_watchlist`, `get_trend` | Snapshot history → growing / shrinking, momentum | no |
| `connection_status` | Which accounts are connected and working | — |
| `asc_list_apps`, `asc_downloads` | Real daily first-time downloads, redownloads, updates, IAP, countries, devices | App Store Connect |
| `asc_store_engagement` | Impressions and product page views by source | App Store Connect |
| `asc_reviews` | Every review in every territory | App Store Connect |
| `play_installs` | Real daily installs, uninstalls, active devices; by country/version/device | Play Console |
| `play_store_visits` | Store listing visitors, installers, conversion by channel/country | Play Console |
| `play_vitals` | Crash and ANR rates, per version, top error clusters | Play Console |
| `play_reviews`, `play_list_reports` | Recent reviews with reply status; report files | Play Console |

### What the stores make public

- **Google Play** shows an install bucket ("10M+"); the store page also carries an install estimate (`installsEstimate`).
- **Apple** publishes no download numbers. Rating-count growth over time is the public proxy, which `get_trend` uses.
- Neither store publishes history, so `track_app` saves snapshots locally (`~/.storepulse/history.json`) and `get_trend` computes the deltas. Run `refresh_watchlist` daily (e.g. as a scheduled task) to build history.
- Store visits are only available to the app owner (owner tools).

## Install

### Claude Desktop (easiest)
Download [`storepulse.mcpb`](https://github.com/mobcoder-prashant/storepulse-mcp/releases/latest/download/storepulse.mcpb) and double-click it. Fill in the optional account fields to unlock owner tools. Keys stay on your computer.

### Claude Code
```bash
npm install && npm run build
claude mcp add storepulse -- node "$(pwd)/dist/index.js"
```

### claude.ai remote connector
A public instance is running. In claude.ai: Settings → Connectors → Add custom connector → `https://storepulse-mcp.onrender.com/mcp`, then sign in with Google when asked.
(Free hosting: the first request after it has been idle takes about 30 seconds.)

To host your own:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/mobcoder-prashant/storepulse-mcp)

Or deploy the Dockerfile anywhere (Railway, Fly.io, Cloud Run), then in claude.ai: Settings → Connectors → Add custom connector → `https://YOUR-HOST/mcp`.
On a shared public deployment, only the public tools are useful; owner tools use the server's environment credentials, so connect private accounts through the local install instead.

## Sign-in, usage counts and privacy

**Hosted connector:** people sign in with Google (Firebase Authentication) the first time they add it. StorePulse stores each account's name, email, first and last use, and how many times each tool ran, in Cloud Firestore. It doesn't store the apps people look up, arguments or results.

**Desktop extension / Claude Code:** no sign-in. When a tool runs, it sends an anonymous ping to the hosted server: a random install ID (saved in `~/.storepulse/install-id`), the tool name, version and OS. Turn it off with the *Share anonymous usage stats* setting in Claude Desktop, or `STOREPULSE_TELEMETRY=off`.

**Owner dashboard:** `https://storepulse-mcp.onrender.com/admin`, sign in with a Google account listed in `ADMIN_EMAILS`. Shows signed-in users, anonymous installs, daily and 7/30-day active users, tool usage and recent users.

### Setting up your own (Firebase)
1. [console.firebase.google.com](https://console.firebase.google.com) → Add project (Google Analytics not needed).
2. Build → Authentication → Get started → Sign-in method → enable **Google**. Then Settings → Authorized domains → add your host (e.g. `storepulse-mcp.onrender.com`).
3. Build → Firestore Database → Create database (production mode; the server writes with a service account, so client rules can stay locked).
4. Project settings → General → Your apps → add a **Web** app → copy the config object → env `FIREBASE_WEB_CONFIG` (as JSON).
5. Project settings → Service accounts → Generate new private key → env `FIREBASE_SERVICE_ACCOUNT` (the whole JSON).
6. Set `ADMIN_EMAILS` to your Google email. `AUTH_SECRET` is any long random string (Render generates it).

Sign-in turns on when `AUTH_SECRET` and `FIREBASE_WEB_CONFIG` are both set; until then `/mcp` stays open.

## Connecting accounts

**App Store Connect**
1. App Store Connect → Users and Access → Integrations → App Store Connect API → generate a key with the **Sales** or **Admin** role (Admin is needed to enable analytics reports).
2. Set `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_PATH` (the `.p8` file) and `ASC_VENDOR_NUMBER` (Payments and Financial Reports, top-left).

**Google Play Console**
1. Google Cloud console → create a service account, download its JSON key. Enable the *Google Play Android Developer API* and *Google Play Developer Reporting API*.
2. Play Console → Users and permissions → invite the service account email; grant *View app information* and *View financial data*.
3. Play Console → Download reports → Statistics → *Copy Cloud Storage URI*; that gives `pubsite_prod_rev_…`.
4. Set `GOOGLE_APPLICATION_CREDENTIALS` (path to the JSON) and `PLAY_REPORTS_BUCKET`.

New service accounts can take up to 24 hours before Play grants report access. Use `connection_status` to check.

## Development

```bash
npm install
npm run build
npm run smoke          # calls every public tool against the live stores
npm run start:http     # remote mode on http://localhost:8787/mcp
npx @anthropic-ai/mcpb pack . storepulse.mcpb   # run after `npm prune --omit=dev`
```

Renaming: change `SERVER_NAME` in `src/util.ts`, `name`/`display_name` in `manifest.json` and `package.json`.
