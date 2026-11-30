import { GoogleAuth } from "google-auth-library";
import type { SignedInUser } from "./auth.js";

// Who uses the connector and how much. Stored in Cloud Firestore (Firebase), through its REST API.
// Records accounts and tool names only, never what was looked up.
// Env: FIREBASE_SERVICE_ACCOUNT (service-account JSON from Firebase > Project settings > Service accounts).
// Without it, counts are kept in memory (local development).
//
// users/{uid}         email, name, kind (signed-in | anonymous), firstSeen, lastSeen, toolCalls, signIns
// stats/global        totalUsers, totalAnonymousInstalls, toolCalls, tools.{name}
// daily/{YYYY-MM-DD}  calls, tools.{name}; subcollection active/{uid}

type Kind = "signed-in" | "anonymous";

let auth: GoogleAuth | undefined;
const sa = () => (process.env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) : undefined);
export const usageStoreConfigured = () => !!process.env.FIREBASE_SERVICE_ACCOUNT;

/** Result of the most recent Firestore write, shown on /health for debugging. */
export let lastUsageWrite: { at: string; ok: boolean; error?: string } | undefined;
const noteWrite = (error?: string) => { lastUsageWrite = { at: new Date().toISOString(), ok: !error, ...(error ? { error: error.slice(0, 300) } : {}) }; };

function base() {
  return `https://firestore.googleapis.com/v1/projects/${sa().project_id}/databases/(default)/documents`;
}
const docName = (path: string) => `projects/${sa().project_id}/databases/(default)/documents/${path}`;

async function fs(path: string, method = "GET", data?: unknown): Promise<any> {
  auth ??= new GoogleAuth({ credentials: sa(), scopes: ["https://www.googleapis.com/auth/datastore"] });
  const client = await auth.getClient();
  const res = await client.request({ url: path.startsWith("http") ? path : base() + path, method: method as any, data });
  return res.data;
}

function value(v: unknown): any {
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (v === null || v === undefined) return { nullValue: null };
  return { stringValue: String(v) };
}

function plain(fields: Record<string, any> = {}): any {
  const out: any = {};
  for (const [k, v] of Object.entries(fields)) {
    if ("integerValue" in v) out[k] = Number(v.integerValue);
    else if ("doubleValue" in v) out[k] = v.doubleValue;
    else if ("timestampValue" in v) out[k] = v.timestampValue;
    else if ("mapValue" in v) out[k] = plain(v.mapValue.fields);
    else out[k] = Object.values(v)[0];
  }
  return out;
}

const write = (path: string, fields: Record<string, unknown>, opts: { create?: boolean; increments?: Record<string, number> } = {}) => ({
  update: { name: docName(path), fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, value(v)])) },
  updateMask: { fieldPaths: Object.keys(fields) },
  ...(opts.create ? { currentDocument: { exists: false } } : {}),
  ...(opts.increments ? { updateTransforms: Object.entries(opts.increments).map(([fieldPath, n]) => ({ fieldPath, increment: { integerValue: String(n) } })) } : {}),
});

const commit = (writes: unknown[]) => fs(":commit", "POST", { writes }).then(
  (r) => { noteWrite(); return r; },
  (e) => {
    const msg = e?.response?.data?.error?.message ?? e.message;
    // "Already exists" is the normal answer for a returning user, not a failure.
    if (!/already exists|ALREADY_EXISTS|FAILED_PRECONDITION/i.test(`${msg} ${e?.response?.data?.error?.status ?? ""}`)) noteWrite(msg);
    throw e;
  },
);
const today = () => new Date().toISOString().slice(0, 10);

// ---- in-memory fallback ----
const mem = { users: new Map<string, any>(), toolCalls: 0, tools: {} as Record<string, number>, daily: {} as Record<string, { calls: number; active: Set<string> }> };

/** First time we see an account (or anonymous install), create it; afterwards just bump counters. */
async function upsertUser(uid: string, kind: Kind, profile: Record<string, unknown>, isSignIn: boolean) {
  const now = new Date();
  if (!usageStoreConfigured()) {
    const u = mem.users.get(uid) ?? { uid, kind, firstSeen: now.toISOString(), toolCalls: 0, signIns: 0 };
    mem.users.set(uid, { ...u, ...profile, lastSeen: now.toISOString(), signIns: u.signIns + (isSignIn ? 1 : 0) });
    return;
  }
  try {
    await commit([
      write(`users/${uid}`, { ...profile, kind, firstSeen: now, lastSeen: now, toolCalls: 0, signIns: isSignIn ? 1 : 0 }, { create: true }),
      write("stats/global", {}, { increments: { [kind === "signed-in" ? "totalUsers" : "totalAnonymousInstalls"]: 1 } }),
    ]);
  } catch (e: any) {
    // 409 / FAILED_PRECONDITION: the user already exists.
    if (![400, 409].includes(e?.response?.status)) throw e;
    await commit([write(`users/${uid}`, { ...profile, lastSeen: now }, isSignIn ? { increments: { signIns: 1 } } : {})]);
  }
}

export async function recordSignIn(user: SignedInUser) {
  await upsertUser(user.uid, "signed-in", { email: user.email ?? null, name: user.name ?? null, provider: user.provider ?? null }, true);
}

export async function recordAnonymousInstall(installId: string, info: { version?: string; platform?: string }) {
  await upsertUser(`anon-${installId}`, "anonymous", { version: info.version ?? null, platform: info.platform ?? null }, false);
}

/** Fire-and-forget from tool handlers; never slows down or breaks a tool call. */
export function recordToolCall(uid: string, tool: string, kind: Kind) {
  const now = new Date();
  if (!usageStoreConfigured()) {
    const u = mem.users.get(uid) ?? { uid, kind, firstSeen: now.toISOString(), toolCalls: 0, signIns: 0 };
    mem.users.set(uid, { ...u, lastSeen: now.toISOString(), toolCalls: u.toolCalls + 1 });
    mem.toolCalls++;
    mem.tools[tool] = (mem.tools[tool] ?? 0) + 1;
    const d = (mem.daily[today()] ??= { calls: 0, active: new Set() });
    d.calls++;
    d.active.add(uid);
    return;
  }
  commit([
    write(`users/${uid}`, { lastSeen: now, kind }, { increments: { toolCalls: 1 } }),
    write("stats/global", {}, { increments: { toolCalls: 1, [`tools.${tool}`]: 1 } }),
    write(`daily/${today()}`, { date: today() }, { increments: { calls: 1, [`tools.${tool}`]: 1 } }),
    write(`daily/${today()}/active/${uid}`, { lastSeen: now, kind }),
  ]).catch((e) => console.error("recordToolCall failed:", e?.response?.data?.error?.message ?? e.message));
}

async function count(parent: string, collection: string, filters: { field: string; op: string; value: unknown }[] = []) {
  const where = filters.length === 0 ? undefined : filters.length === 1
    ? { fieldFilter: { field: { fieldPath: filters[0].field }, op: filters[0].op, value: value(filters[0].value) } }
    : { compositeFilter: { op: "AND", filters: filters.map((f) => ({ fieldFilter: { field: { fieldPath: f.field }, op: f.op, value: value(f.value) } })) } };
  const res = await fs(`${parent}:runAggregationQuery`, "POST", {
    structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: collection }], ...(where ? { where } : {}) }, aggregations: [{ alias: "n", count: {} }] },
  });
  return Number(res[0]?.result?.aggregateFields?.n?.integerValue ?? 0);
}

export async function getStats() {
  const ago = (days: number) => new Date(Date.now() - days * 86400_000);
  if (!usageStoreConfigured()) {
    const users = [...mem.users.values()];
    const active = (d: number) => users.filter((u) => new Date(u.lastSeen) >= ago(d)).length;
    return {
      store: "memory (set FIREBASE_SERVICE_ACCOUNT to persist)",
      signedInUsers: users.filter((u) => u.kind === "signed-in").length,
      anonymousInstalls: users.filter((u) => u.kind === "anonymous").length,
      activeUsers: { last24h: active(1), last7d: active(7), last30d: active(30) },
      toolCalls: mem.toolCalls,
      tools: mem.tools,
      daily: Object.entries(mem.daily).map(([date, d]) => ({ date, calls: d.calls, activeUsers: d.active.size })),
      recentUsers: users.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)).slice(0, 25),
    };
  }
  const [global, signedIn, anon, a1, a7, a30, recent, days] = await Promise.all([
    fs("/stats/global").catch(() => ({ fields: {} })),
    count("", "users", [{ field: "kind", op: "EQUAL", value: "signed-in" }]),
    count("", "users", [{ field: "kind", op: "EQUAL", value: "anonymous" }]),
    count("", "users", [{ field: "lastSeen", op: "GREATER_THAN_OR_EQUAL", value: ago(1) }]),
    count("", "users", [{ field: "lastSeen", op: "GREATER_THAN_OR_EQUAL", value: ago(7) }]),
    count("", "users", [{ field: "lastSeen", op: "GREATER_THAN_OR_EQUAL", value: ago(30) }]),
    fs(":runQuery", "POST", { structuredQuery: { from: [{ collectionId: "users" }], orderBy: [{ field: { fieldPath: "lastSeen" }, direction: "DESCENDING" }], limit: 25 } }),
    fs("/daily?pageSize=30&orderBy=date%20desc").catch(() => ({ documents: [] })),
  ]);
  const g = plain(global.fields);
  const daily = await Promise.all((days.documents ?? []).map(async (d: any) => {
    const f = plain(d.fields);
    return { date: f.date, calls: f.calls ?? 0, activeUsers: await count(`/daily/${f.date}`, "active"), tools: f.tools };
  }));
  return {
    store: "firestore",
    signedInUsers: signedIn,
    anonymousInstalls: anon,
    activeUsers: { last24h: a1, last7d: a7, last30d: a30 },
    toolCalls: g.toolCalls ?? 0,
    tools: g.tools ?? {},
    daily: daily.sort((a, b) => a.date.localeCompare(b.date)),
    recentUsers: recent.filter((r: any) => r.document).map((r: any) => ({ uid: r.document.name.split("/").pop(), ...plain(r.document.fields) })),
  };
}
