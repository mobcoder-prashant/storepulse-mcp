import { GoogleAuth } from "google-auth-library";
import { decodeReport, direction, monthRange, num, parseDelimited } from "../util.js";
import type { NormalizedReview } from "../insights.js";

// Google Play Console, through a Google Cloud service account invited to the Play Console account.
// Env: GOOGLE_APPLICATION_CREDENTIALS (path to service-account JSON) or PLAY_SERVICE_ACCOUNT_JSON (the JSON itself),
//      PLAY_REPORTS_BUCKET (e.g. pubsite_prod_rev_01234567890987654321, from Play Console > Download reports > Copy Cloud Storage URI).

const SCOPES = [
  "https://www.googleapis.com/auth/devstorage.read_only",
  "https://www.googleapis.com/auth/androidpublisher",
  "https://www.googleapis.com/auth/playdeveloperreporting",
];

export function playConfigured() {
  return !!(process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.PLAY_SERVICE_ACCOUNT_JSON);
}

let auth: GoogleAuth | undefined;
function client() {
  if (!playConfigured()) throw new Error("Google Play Console is not connected. Set GOOGLE_APPLICATION_CREDENTIALS to a service-account JSON that has access in Play Console.");
  auth ??= new GoogleAuth({
    scopes: SCOPES,
    ...(process.env.PLAY_SERVICE_ACCOUNT_JSON ? { credentials: JSON.parse(process.env.PLAY_SERVICE_ACCOUNT_JSON) } : { keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS }),
  });
  return auth;
}

async function gget(url: string, init: { method?: string; data?: unknown; raw?: boolean } = {}): Promise<any> {
  const c = await client().getClient();
  try {
    const res = await c.request({ url, method: (init.method as any) ?? "GET", data: init.data, responseType: init.raw ? "arraybuffer" : "json" });
    return init.raw ? Buffer.from(res.data as ArrayBuffer) : res.data;
  } catch (e: any) {
    if (init.raw && e?.response?.status === 404) return null;
    const body = e?.response?.data;
    throw new Error(`Google API ${e?.response?.status ?? ""}: ${typeof body === "object" ? JSON.stringify(body).slice(0, 400) : String(e.message)}`);
  }
}

function bucket(b?: string) {
  const name = (b ?? process.env.PLAY_REPORTS_BUCKET ?? "").replace(/^gs:\/\//, "").replace(/\/.*$/, "");
  if (!name) throw new Error("Set PLAY_REPORTS_BUCKET or pass bucket (Play Console > Download reports > Statistics > Copy Cloud Storage URI).");
  return name;
}

async function readObject(bkt: string, path: string) {
  const buf = await gget(`https://storage.googleapis.com/storage/v1/b/${bkt}/o/${encodeURIComponent(path)}?alt=media`, { raw: true });
  return buf ? parseDelimited(decodeReport(buf)) : null;
}

export async function playListReports(prefix = "stats/installs/", bkt?: string) {
  const data = await gget(`https://storage.googleapis.com/storage/v1/b/${bucket(bkt)}/o?prefix=${encodeURIComponent(prefix)}&maxResults=500`);
  return (data.items ?? []).map((i: any) => ({ path: i.name, updated: i.updated, sizeBytes: Number(i.size) }));
}

export async function playInstalls(opts: { packageName: string; startMonth: string; endMonth: string; dimension?: "overview" | "country" | "app_version" | "os_version" | "device"; bucket?: string }) {
  const bkt = bucket(opts.bucket);
  const dim = opts.dimension ?? "overview";
  const months = monthRange(opts.startMonth, opts.endMonth);
  const rows: Record<string, string>[] = [];
  const missing: string[] = [];
  for (const m of months) {
    const r = await readObject(bkt, `stats/installs/installs_${opts.packageName}_${m}_${dim}.csv`);
    r ? rows.push(...r) : missing.push(m);
  }
  if (dim !== "overview") {
    const key = Object.keys(rows[0] ?? {}).find((k) => !/date|package|install|uninstall|upgrade|event/i.test(k)) ?? "Dimension";
    const agg: Record<string, { installs: number; uninstalls: number }> = {};
    for (const r of rows) {
      const a = (agg[r[key]] ??= { installs: 0, uninstalls: 0 });
      a.installs += num(r["Daily Device Installs"] ?? r["Install events"]);
      a.uninstalls += num(r["Daily Device Uninstalls"] ?? r["Uninstall events"]);
    }
    return { dimension: key, missingMonths: missing, breakdown: Object.entries(agg).sort((a, b) => b[1].installs - a[1].installs).slice(0, 30).map(([k, v]) => ({ [key]: k, ...v })) };
  }
  const daily = rows.map((r) => ({
    date: r["Date"],
    deviceInstalls: num(r["Daily Device Installs"]),
    deviceUninstalls: num(r["Daily Device Uninstalls"]),
    userInstalls: num(r["Daily User Installs"]),
    activeDevices: num(r["Active Device Installs"]),
    installEvents: num(r["Install events"]),
    uninstallEvents: num(r["Uninstall events"]),
  })).sort((a, b) => a.date.localeCompare(b.date));
  const sum = (k: keyof (typeof daily)[number]) => daily.reduce((s, d) => s + (d[k] as number), 0);
  return {
    missingMonths: missing,
    totals: { deviceInstalls: sum("deviceInstalls"), deviceUninstalls: sum("deviceUninstalls"), userInstalls: sum("userInstalls"), netInstalls: sum("deviceInstalls") - sum("deviceUninstalls") },
    latestActiveDevices: daily.at(-1)?.activeDevices,
    installTrend: direction(daily.map((d) => d.deviceInstalls)),
    uninstallTrend: direction(daily.map((d) => d.deviceUninstalls)),
    daily,
  };
}

/** Store listing visitors and conversion, from the "retained installers" acquisition reports. */
export async function playStoreVisits(opts: { packageName: string; startMonth: string; endMonth: string; dimension?: "channel" | "country"; bucket?: string }) {
  const bkt = bucket(opts.bucket);
  const dim = opts.dimension ?? "channel";
  const rows: Record<string, string>[] = [];
  const missing: string[] = [];
  for (const m of monthRange(opts.startMonth, opts.endMonth)) {
    const r = await readObject(bkt, `acquisition/retained_installers/retained_installers_${opts.packageName}_${m}_${dim}.csv`);
    r ? rows.push(...r) : missing.push(m);
  }
  const key = dim === "channel" ? "Acquisition Channel" : Object.keys(rows[0] ?? {}).find((k) => /country/i.test(k)) ?? "Country";
  const byDate: Record<string, { visitors: number; installers: number }> = {};
  const byKey: Record<string, { visitors: number; installers: number }> = {};
  for (const r of rows) {
    const v = num(r["Store Listing Visitors"]), i = num(r["Installers"]);
    const d = (byDate[r["Date"]] ??= { visitors: 0, installers: 0 });
    d.visitors += v; d.installers += i;
    const k = (byKey[r[key]] ??= { visitors: 0, installers: 0 });
    k.visitors += v; k.installers += i;
  }
  const dates = Object.keys(byDate).sort();
  const conv = (x: { visitors: number; installers: number }) => (x.visitors ? Math.round((x.installers / x.visitors) * 1000) / 10 + "%" : "n/a");
  const total = Object.values(byDate).reduce((a, x) => ({ visitors: a.visitors + x.visitors, installers: a.installers + x.installers }), { visitors: 0, installers: 0 });
  return {
    missingMonths: missing,
    totals: { ...total, conversion: conv(total) },
    visitorTrend: direction(dates.map((d) => byDate[d].visitors)),
    conversionTrend: direction(dates.map((d) => (byDate[d].visitors ? byDate[d].installers / byDate[d].visitors : 0))),
    [`by_${dim}`]: Object.entries(byKey).sort((a, b) => b[1].visitors - a[1].visitors).slice(0, 25).map(([k, v]) => ({ [key]: k, ...v, conversion: conv(v) })),
    daily: dates.map((d) => ({ date: d, ...byDate[d], conversion: conv(byDate[d]) })),
  };
}

const REPORTING = "https://playdeveloperreporting.googleapis.com/v1beta1";

/** Crash and ANR rates (Android vitals), plus the top error clusters, for debugging releases. */
export async function playVitals(packageName: string, days = 28, byVersion = false) {
  const query = async (set: "crashRateMetricSet" | "anrRateMetricSet", metrics: string[]) => {
    const meta = await gget(`${REPORTING}/apps/${packageName}/${set}`);
    const end = meta.freshnessInfo?.freshnesses?.find((f: any) => f.aggregationPeriod === "DAILY")?.latestEndTime;
    if (!end) return { error: "No daily freshness info; vitals may be unavailable for this app." };
    const endDate = new Date(Date.UTC(end.year, end.month - 1, end.day));
    const startDate = new Date(endDate.getTime() - days * 86400_000);
    const dt = (d: Date) => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), timeZone: { id: "America/Los_Angeles" } });
    const res = await gget(`${REPORTING}/apps/${packageName}/${set}:query`, {
      method: "POST",
      data: { timelineSpec: { aggregationPeriod: "DAILY", startTime: dt(startDate), endTime: dt(endDate) }, metrics, dimensions: byVersion ? ["versionCode"] : [], pageSize: 1000 },
    });
    const rows = (res.rows ?? []).map((r: any) => ({
      date: `${r.startTime.year}-${String(r.startTime.month).padStart(2, "0")}-${String(r.startTime.day).padStart(2, "0")}`,
      ...Object.fromEntries((r.dimensions ?? []).map((d: any) => [d.dimension, d.stringValue ?? d.int64Value])),
      ...Object.fromEntries((r.metrics ?? []).map((m: any) => [m.metric, m.decimalValue?.value !== undefined ? Number(m.decimalValue.value) : num(m.int64Value)])),
    }));
    return { rows, trend: byVersion ? undefined : direction(rows.map((r: any) => r[metrics[0]] ?? 0)) };
  };

  const [crash, anr, issues] = await Promise.all([
    query("crashRateMetricSet", ["crashRate", "userPerceivedCrashRate", "distinctUsers"]),
    query("anrRateMetricSet", ["anrRate", "userPerceivedAnrRate", "distinctUsers"]),
    gget(`${REPORTING}/apps/${packageName}/errorIssues:search?pageSize=15`).catch((e) => ({ error: String(e.message) })),
  ]);
  return {
    thresholds: "Google Play 'bad behavior' thresholds: user-perceived crash rate 1.09%, user-perceived ANR rate 0.47%.",
    crashes: crash,
    anrs: anr,
    topErrorIssues: issues.error ? issues : (issues.errorIssues ?? []).map((i: any) => ({
      type: i.type, cause: i.cause, location: i.location, reports: i.errorReportCount, distinctUsers: i.distinctUsers,
      firstVersion: i.firstAppVersion?.versionCode, lastVersion: i.lastAppVersion?.versionCode, link: i.issueUri,
    })),
  };
}

export async function playReviews(packageName: string, count = 100): Promise<NormalizedReview[]> {
  const out: NormalizedReview[] = [];
  let token: string | undefined;
  do {
    const data: any = await gget(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/reviews?maxResults=100${token ? `&token=${token}` : ""}`);
    for (const r of data.reviews ?? []) {
      const user = r.comments?.find((c: any) => c.userComment)?.userComment;
      if (!user) continue;
      out.push({
        id: r.reviewId, author: r.authorName, score: user.starRating, text: user.text?.trim() ?? "",
        date: new Date(Number(user.lastModified?.seconds ?? 0) * 1000).toISOString(),
        version: user.appVersionName, territory: user.reviewerLanguage,
        replied: !!r.comments?.some((c: any) => c.developerComment),
      });
    }
    token = data.tokenPagination?.nextPageToken;
  } while (token && out.length < count);
  return out.slice(0, count);
}
