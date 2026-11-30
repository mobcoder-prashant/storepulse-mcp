import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Store } from "./util.js";

// Stores never publish historical public numbers, so we build our own history:
// every details lookup saves a snapshot, and trends are computed from the deltas.

export interface Snapshot {
  ts: string;
  store: Store;
  appId: string;
  title?: string;
  installs?: number;
  ratingCount?: number;
  reviewCount?: number;
  rating?: number;
  version?: string;
}

const dir = process.env.STOREPULSE_DATA_DIR ?? join(homedir(), ".storepulse");
const file = join(dir, "history.json");

function load(): { snapshots: Snapshot[]; watchlist: { store: Store; appId: string; country: string }[] } {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { snapshots: [], watchlist: [] };
  }
}

function save(data: ReturnType<typeof load>) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 1));
}

export function recordSnapshot(s: Omit<Snapshot, "ts">) {
  const data = load();
  const last = [...data.snapshots].reverse().find((x) => x.store === s.store && x.appId === s.appId);
  // One snapshot per app per hour is plenty.
  if (last && Date.now() - +new Date(last.ts) < 3600_000) return;
  data.snapshots.push({ ts: new Date().toISOString(), ...s });
  save(data);
}

export function addToWatchlist(store: Store, appId: string, country: string) {
  const data = load();
  if (!data.watchlist.some((w) => w.store === store && w.appId === appId)) data.watchlist.push({ store, appId, country });
  save(data);
  return data.watchlist;
}

export function getWatchlist() {
  return load().watchlist;
}

export function trendFor(store: Store, appId: string) {
  const snaps = load().snapshots.filter((s) => s.store === store && s.appId === appId);
  if (snaps.length < 2) {
    return { snapshots: snaps.length, note: "Need at least two snapshots taken at different times. Call track_app now and again later (or use refresh_watchlist daily)." };
  }
  const metric = store === "google" ? "installs" : "ratingCount";
  const points = snaps.filter((s) => s[metric] !== undefined).map((s) => ({ ts: s.ts, value: s[metric] as number }));
  const rates: { from: string; to: string; perDay: number }[] = [];
  for (let i = 1; i < points.length; i++) {
    const days = (+new Date(points[i].ts) - +new Date(points[i - 1].ts)) / 86400_000;
    if (days <= 0) continue;
    rates.push({ from: points[i - 1].ts, to: points[i].ts, perDay: Math.round((points[i].value - points[i - 1].value) / days) });
  }
  const lastRate = rates.at(-1)?.perDay;
  const prevRate = rates.at(-2)?.perDay;
  const first = snaps[0], last = snaps.at(-1)!;
  return {
    metric: store === "google" ? "installs (Play's public install estimate)" : "ratingCount (proxy for downloads, Apple publishes no install numbers)",
    snapshots: snaps.length,
    firstSnapshot: first,
    latestSnapshot: last,
    totalChange: points.length ? points.at(-1)!.value - points[0].value : undefined,
    ratingChange: first.rating !== undefined && last.rating !== undefined ? Math.round((last.rating - first.rating) * 1000) / 1000 : undefined,
    growthPerDay: rates,
    momentum: lastRate === undefined || prevRate === undefined ? "need 3+ snapshots for momentum" : lastRate > prevRate * 1.1 ? "accelerating" : lastRate < prevRate * 0.9 ? "slowing" : "steady",
    versionsSeen: [...new Set(snaps.map((s) => s.version).filter(Boolean))],
  };
}
