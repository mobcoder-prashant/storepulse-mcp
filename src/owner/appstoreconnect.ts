import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { dateRange, decodeReport, direction, mapLimit, num, parseDelimited } from "../util.js";
import type { NormalizedReview } from "../insights.js";

// App Store Connect API, authenticated with a team API key (Users and Access > Integrations > App Store Connect API).
// Env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PATH (or ASC_PRIVATE_KEY), ASC_VENDOR_NUMBER (for sales reports).

const BASE = "https://api.appstoreconnect.apple.com";

export function ascConfigured() {
  return !!(process.env.ASC_KEY_ID && process.env.ASC_ISSUER_ID && (process.env.ASC_PRIVATE_KEY_PATH || process.env.ASC_PRIVATE_KEY));
}

let cached: { token: string; exp: number } | undefined;

function token() {
  if (!ascConfigured()) throw new Error("App Store Connect is not connected. Set ASC_KEY_ID, ASC_ISSUER_ID and ASC_PRIVATE_KEY_PATH (the .p8 file).");
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.exp - 60 > now) return cached.token;
  const pem = process.env.ASC_PRIVATE_KEY?.replace(/\\n/g, "\n") ?? readFileSync(process.env.ASC_PRIVATE_KEY_PATH!, "utf8");
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const exp = now + 1100;
  const input = `${b64({ alg: "ES256", kid: process.env.ASC_KEY_ID, typ: "JWT" })}.${b64({ iss: process.env.ASC_ISSUER_ID, iat: now, exp, aud: "appstoreconnect-v1" })}`;
  const sig = sign("sha256", Buffer.from(input), { key: createPrivateKey(pem), dsaEncoding: "ieee-p1363" }).toString("base64url");
  cached = { token: `${input}.${sig}`, exp };
  return cached.token;
}

async function asc(path: string, init?: RequestInit & { raw?: boolean }): Promise<any> {
  const res = await fetch(path.startsWith("http") ? path : BASE + path, {
    ...init,
    headers: { authorization: `Bearer ${token()}`, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (res.status === 404 && init?.raw) return null;
  if (!res.ok) throw new Error(`App Store Connect ${res.status}: ${(await res.text()).slice(0, 400)}`);
  return init?.raw ? Buffer.from(await res.arrayBuffer()) : res.json();
}

export async function ascListApps() {
  const data = await asc("/v1/apps?limit=200&fields[apps]=name,bundleId,sku,primaryLocale");
  return data.data.map((a: any) => ({ appId: a.id, name: a.attributes.name, bundleId: a.attributes.bundleId, sku: a.attributes.sku }));
}

// Product type identifiers from Apple's sales report reference.
const FIRST_TIME = new Set(["1", "1F", "1T", "F1", "1E", "1EP", "1EU"]);
const REDOWNLOAD = new Set(["3", "3F", "3T", "F3"]);
const UPDATE = new Set(["7", "7F", "7T", "F7"]);
const IAP = new Set(["IA1", "IA9", "IAY", "IAC", "FI1", "IA1-M", "IA9-M", "IAY-M"]);

export async function ascDownloads(opts: { startDate: string; endDate: string; appId?: string; sku?: string }) {
  const vendor = process.env.ASC_VENDOR_NUMBER;
  if (!vendor) throw new Error("Set ASC_VENDOR_NUMBER (App Store Connect > Payments and Financial Reports, top-left).");
  const days = dateRange(opts.startDate, opts.endDate);
  if (days.length > 92) throw new Error("Use a range of 92 days or less.");

  const perDay = await mapLimit(days, 6, async (day) => {
    const q = new URLSearchParams({
      "filter[frequency]": "DAILY", "filter[reportDate]": day, "filter[reportSubType]": "SUMMARY",
      "filter[reportType]": "SALES", "filter[vendorNumber]": vendor, "filter[version]": "1_1",
    });
    const buf = await asc(`/v1/salesReports?${q}`, { raw: true, headers: { accept: "application/a-gzip" } });
    return { day, rows: buf ? parseDelimited(decodeReport(buf)) : null };
  });

  const countries: Record<string, number> = {};
  const devices: Record<string, number> = {};
  const daily = perDay.map(({ day, rows }) => {
    const t = { date: day, firstTimeDownloads: 0, redownloads: 0, updates: 0, inAppPurchases: 0, proceeds: 0, reportAvailable: rows !== null };
    for (const r of rows ?? []) {
      if (opts.appId && r["Apple Identifier"] !== opts.appId && r["Parent Identifier"] !== opts.sku) continue;
      if (opts.sku && r["SKU"] !== opts.sku && r["Parent Identifier"] !== opts.sku) continue;
      const units = num(r["Units"]), type = r["Product Type Identifier"];
      if (FIRST_TIME.has(type)) {
        t.firstTimeDownloads += units;
        countries[r["Country Code"]] = (countries[r["Country Code"]] ?? 0) + units;
        devices[r["Device"]] = (devices[r["Device"]] ?? 0) + units;
      } else if (REDOWNLOAD.has(type)) t.redownloads += units;
      else if (UPDATE.has(type)) t.updates += units;
      else if (IAP.has(type)) t.inAppPurchases += units;
      t.proceeds += num(r["Developer Proceeds"]) * units;
    }
    t.proceeds = Math.round(t.proceeds * 100) / 100;
    return t;
  });

  const available = daily.filter((d) => d.reportAvailable);
  const top = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => ({ [k]: v }));
  return {
    range: { start: opts.startDate, end: opts.endDate },
    totals: {
      firstTimeDownloads: available.reduce((s, d) => s + d.firstTimeDownloads, 0),
      redownloads: available.reduce((s, d) => s + d.redownloads, 0),
      updates: available.reduce((s, d) => s + d.updates, 0),
      inAppPurchases: available.reduce((s, d) => s + d.inAppPurchases, 0),
    },
    downloadTrend: direction(available.map((d) => d.firstTimeDownloads)),
    topCountries: top(countries),
    devices: top(devices),
    daily,
    notes: "Daily reports appear about one day late. Days with reportAvailable=false had no report yet (or no sales). Proceeds are in each row's proceeds currency, summed as-is.",
  };
}

export async function ascReviews(appId: string, count = 200): Promise<NormalizedReview[]> {
  const out: NormalizedReview[] = [];
  let url: string | undefined = `/v1/apps/${appId}/customerReviews?sort=-createdDate&limit=200&include=response`;
  while (url && out.length < count) {
    const data: any = await asc(url);
    const responded = new Set((data.included ?? []).map((i: any) => i.relationships?.review?.data?.id).filter(Boolean));
    for (const r of data.data) {
      out.push({ id: r.id, date: r.attributes.createdDate, score: r.attributes.rating, title: r.attributes.title, text: r.attributes.body ?? "", author: r.attributes.reviewerNickname, territory: r.attributes.territory, replied: responded.has(r.id) || !!r.relationships?.response?.data });
    }
    url = data.links?.next;
  }
  return out.slice(0, count);
}

/**
 * Store visits (impressions, product page views, downloads by source) come from the Analytics Reports API.
 * It is asynchronous: the first call creates an ongoing report request, and Apple starts producing data ~1-2 days later.
 */
export async function ascStoreEngagement(appId: string, maxDays = 14) {
  const reqs = await asc(`/v1/apps/${appId}/analyticsReportRequests`);
  let request = reqs.data.find((r: any) => r.attributes.accessType === "ONGOING" && !r.attributes.stoppedDueToInactivity);
  if (!request) {
    const created = await asc("/v1/analyticsReportRequests", {
      method: "POST",
      body: JSON.stringify({ data: { type: "analyticsReportRequests", attributes: { accessType: "ONGOING" }, relationships: { app: { data: { type: "apps", id: appId } } } } }),
    });
    return { status: "requested", requestId: created.data.id, note: "Analytics reports were just enabled for this app. Apple usually needs 24-48 hours to generate the first data; run this tool again then." };
  }

  const reports = await asc(`/v1/analyticsReportRequests/${request.id}/reports?filter[category]=APP_STORE_ENGAGEMENT&limit=200`);
  const report = reports.data.find((r: any) => /Discovery and Engagement Standard/i.test(r.attributes.name)) ?? reports.data.find((r: any) => /Discovery and Engagement/i.test(r.attributes.name));
  if (!report) return { status: "pending", available: reports.data.map((r: any) => r.attributes.name), note: "Engagement report not generated yet." };

  const instances = await asc(`/v1/analyticsReports/${report.id}/instances?filter[granularity]=DAILY&limit=200`);
  const latest = instances.data.sort((a: any, b: any) => b.attributes.processingDate.localeCompare(a.attributes.processingDate)).slice(0, maxDays);
  if (latest.length === 0) return { status: "pending", report: report.attributes.name, note: "No daily instances yet." };

  const rows: Record<string, string>[] = [];
  await mapLimit(latest, 4, async (inst: any) => {
    const segs = await asc(`/v1/analyticsReportInstances/${inst.id}/segments`);
    for (const s of segs.data) {
      const buf = await fetch(s.attributes.url).then((r) => r.arrayBuffer());
      rows.push(...parseDelimited(decodeReport(Buffer.from(buf))));
    }
  });

  const pick = (r: Record<string, string>, ...names: string[]) => names.map((n) => r[n]).find((v) => v !== undefined) ?? "";
  const byDateEvent: Record<string, Record<string, number>> = {};
  const bySource: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    const date = pick(r, "Date"), event = pick(r, "Event") || "Unknown", source = pick(r, "Source Type") || "Unknown";
    const count = num(pick(r, "Counts", "Count"));
    (byDateEvent[date] ??= {})[event] = (byDateEvent[date][event] ?? 0) + count;
    (bySource[event] ??= {})[source] = (bySource[event][source] ?? 0) + count;
  }
  const dates = Object.keys(byDateEvent).sort();
  const series = (ev: RegExp) => dates.map((d) => Object.entries(byDateEvent[d]).filter(([k]) => ev.test(k)).reduce((s, [, v]) => s + v, 0));
  return {
    status: "ok",
    report: report.attributes.name,
    daily: dates.map((d) => ({ date: d, ...byDateEvent[d] })),
    eventsBySource: bySource,
    impressionsTrend: direction(series(/impression/i)),
    pageViewsTrend: direction(series(/page view/i)),
    note: "Apple applies privacy thresholds, so very small counts may be missing.",
  };
}
