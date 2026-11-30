import { firebaseWebConfig } from "./auth.js";

// Server-rendered pages: the OAuth sign-in screen and the owner's usage dashboard.
// Both sign in with Google through the Firebase JS SDK and hand the ID token to the server.

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const ICON = `<svg viewBox="0 0 512 512" width="44" height="44"><rect width="512" height="512" rx="112" fill="#3B6FE0"/><g fill="#fff" opacity=".28"><rect x="108" y="300" width="56" height="104" rx="14"/><rect x="190" y="240" width="56" height="164" rx="14"/><rect x="272" y="270" width="56" height="134" rx="14"/><rect x="354" y="180" width="56" height="224" rx="14"/></g><polyline points="88,250 170,250 205,160 250,330 292,200 322,250 424,250" fill="none" stroke="#fff" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/><circle cx="424" cy="250" r="22" fill="#fff"/></svg>`;

const STYLE = `
:root{--bg:#f6f7fb;--card:#fff;--text:#14161f;--muted:#5d6475;--line:#e3e6ee;--accent:#3B6FE0;--err:#c0392b}
@media (prefers-color-scheme:dark){:root{--bg:#0e1117;--card:#171b24;--text:#e8eaf0;--muted:#9aa1b2;--line:#2a303c;--accent:#6b93f0;--err:#ff7a6b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:32px;max-width:420px;margin:10vh auto 0;text-align:center}
h1{font-size:22px;margin:16px 0 6px;font-weight:600}p{color:var(--muted);margin:0 0 20px}
button,input{font:inherit}button.primary{width:100%;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--text);cursor:pointer;display:flex;gap:10px;align-items:center;justify-content:center;font-weight:500}
button.primary:hover{border-color:var(--accent)}input{width:100%;padding:11px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--text);margin-bottom:10px}
.err{color:var(--err);font-size:13px;min-height:20px;margin-top:12px}.fine{font-size:12px;color:var(--muted);margin-top:22px;text-align:left}
@media (max-width:480px){.card{margin:16px;padding:24px}}`;

const GOOGLE_G = `<svg width="18" height="18" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.8 6C12.3 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4 7.1-10 7.1-17.5z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6C1 16.6 0 20.2 0 24s1 7.4 2.6 10.7l7.8-6z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.7-4.1-13.6-9.8l-7.8 6C6.6 42.6 14.6 48 24 48z"/></svg>`;

/** Shared client script: produces an ID token via Google (Firebase) or the dev email box, then calls onToken. */
function signInScript(onToken: string) {
  const cfg = firebaseWebConfig();
  if (process.env.AUTH_DEV_MODE === "1" && !cfg) {
    return `<script>
document.getElementById('signin').onclick = async () => {
  const email = document.getElementById('devEmail').value.trim();
  if (!email.includes('@')) { document.getElementById('err').textContent = 'Enter an email first'; return; }
  await (${onToken})('dev:' + email);
};</script>`;
  }
  return `<script type="module">
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
const auth = getAuth(initializeApp(${JSON.stringify(cfg ?? {})}));
const err = document.getElementById('err');
document.getElementById('signin').onclick = async () => {
  err.textContent = '';
  try {
    const cred = await signInWithPopup(auth, new GoogleAuthProvider());
    await (${onToken})(await cred.user.getIdToken());
  } catch (e) { err.textContent = e.code === 'auth/popup-blocked' ? 'Allow pop-ups for this page and try again.' : (e.message || 'Sign-in failed'); }
};</script>`;
}

const devBox = () => (process.env.AUTH_DEV_MODE === "1" && !firebaseWebConfig() ? `<input id="devEmail" type="email" placeholder="you@example.com (dev mode)">` : "");

export function signInPage(request: string, clientName?: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in to StorePulse</title><style>${STYLE}</style></head><body>
<main class="card">${ICON}
<h1>Sign in to StorePulse</h1>
<p>${clientName ? `${esc(clientName)} wants to use StorePulse.` : "Connect StorePulse to Claude."} Sign in to continue.</p>
${devBox()}
<button class="primary" id="signin">${GOOGLE_G} Continue with Google</button>
<div class="err" id="err" role="alert"></div>
<div class="fine">StorePulse stores your name and email, when you use it, and which tools you call, so we can count users. It doesn't store the apps you look up or anything you type.</div>
</main>
${signInScript(`async (idToken) => {
  const r = await fetch('/auth/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request: ${JSON.stringify(request)}, idToken }) });
  const data = await r.json();
  if (!r.ok) { document.getElementById('err').textContent = data.error || 'Sign-in failed'; return; }
  document.querySelector('h1').textContent = 'Signed in. Returning to Claude...';
  location.href = data.redirect;
}`)}
</body></html>`;
}

export function adminPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>StorePulse usage</title><style>${STYLE}
.wrap{max-width:1000px;margin:0 auto;padding:24px 16px}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:18px 0}
.tile{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}.tile b{display:block;font-size:28px;font-variant-numeric:tabular-nums}.tile span{color:var(--muted);font-size:13px}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:14px;overflow-x:auto}h2{font-size:16px;margin:0 0 10px;font-weight:600}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:7px 8px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}th{color:var(--muted);font-weight:500}td.n{text-align:right;font-variant-numeric:tabular-nums}
.bar{height:10px;background:var(--accent);border-radius:5px;min-width:2px}header{display:flex;gap:12px;align-items:center}</style></head><body>
<main class="card" id="gate">${ICON}<h1>StorePulse usage</h1><p>Owner sign-in</p>${devBox()}
<button class="primary" id="signin">${GOOGLE_G} Continue with Google</button><div class="err" id="err" role="alert"></div></main>
<div class="wrap" id="dash" hidden></div>
${signInScript(`async (idToken) => {
  const r = await fetch('/admin/api/stats', { headers: { authorization: 'Bearer ' + idToken } });
  const s = await r.json();
  if (!r.ok) { document.getElementById('err').textContent = s.error || 'Not allowed'; return; }
  const e = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const fmt = (n) => Number(n || 0).toLocaleString();
  const tools = Object.entries(s.tools || {}).sort((a, b) => b[1] - a[1]);
  const maxT = Math.max(1, ...tools.map((t) => t[1]));
  const maxD = Math.max(1, ...s.daily.map((d) => d.activeUsers));
  document.getElementById('gate').hidden = true;
  const dash = document.getElementById('dash'); dash.hidden = false;
  dash.innerHTML = '<header>${ICON.replace(/'/g, "\\'")}<div><h1 style="margin:0">StorePulse usage</h1><p style="margin:0">Data store: ' + e(s.store) + '</p></div></header>'
    + '<div class="tiles">'
    + [['Signed-in users', s.signedInUsers], ['Desktop installs (anonymous)', s.anonymousInstalls], ['Active today', s.activeUsers.last24h], ['Active 7 days', s.activeUsers.last7d], ['Active 30 days', s.activeUsers.last30d], ['Tool calls', s.toolCalls]]
        .map(([l, v]) => '<div class="tile"><b>' + fmt(v) + '</b><span>' + l + '</span></div>').join('')
    + '</div><section><h2>Daily active users</h2><table><tr><th>Date</th><th>Active users</th><th></th><th>Tool calls</th></tr>'
    + s.daily.slice().reverse().map((d) => '<tr><td>' + e(d.date) + '</td><td class="n">' + fmt(d.activeUsers) + '</td><td style="width:50%"><div class="bar" style="width:' + (d.activeUsers / maxD * 100) + '%"></div></td><td class="n">' + fmt(d.calls) + '</td></tr>').join('')
    + '</table></section><section><h2>Tools used</h2><table>'
    + tools.map(([t, n]) => '<tr><td>' + e(t) + '</td><td style="width:55%"><div class="bar" style="width:' + (n / maxT * 100) + '%"></div></td><td class="n">' + fmt(n) + '</td></tr>').join('')
    + '</table></section><section><h2>Recent users</h2><table><tr><th>User</th><th>Type</th><th>Tool calls</th><th>First seen</th><th>Last seen</th></tr>'
    + s.recentUsers.map((u) => '<tr><td>' + e(u.email || u.platform || u.uid) + '</td><td>' + e(u.kind) + '</td><td class="n">' + fmt(u.toolCalls) + '</td><td>' + e((u.firstSeen || '').slice(0, 10)) + '</td><td>' + e((u.lastSeen || '').replace('T', ' ').slice(0, 16)) + '</td></tr>').join('')
    + '</table></section>';
}`)}
</body></html>`;
}
