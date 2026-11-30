import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SERVER_NAME, SERVER_VERSION, type Store } from "./util.js";
import { appleDetails, appleReviews, appleSearch, appleTopCharts } from "./public/apple.js";
import { googleDetails, googleReviews, googleSearch, googleTopCharts } from "./public/google.js";
import { analyzeReviews } from "./insights.js";
import { addToWatchlist, getWatchlist, recordSnapshot, trendFor } from "./history.js";
import { ascConfigured, ascDownloads, ascListApps, ascReviews, ascStoreEngagement } from "./owner/appstoreconnect.js";
import { playConfigured, playInstalls, playListReports, playReviews, playStoreVisits, playVitals } from "./owner/playconsole.js";

const store = z.enum(["apple", "google"]).describe("apple = App Store, google = Google Play");
const country = z.string().length(2).default("us").describe("Two-letter store country code");
const appId = z.string().describe("Apple: numeric App Store id or bundle id. Google: package name, e.g. com.spotify.music");
const month = z.string().regex(/^\d{4}-\d{2}$/).describe("YYYY-MM");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD");

const text = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });

export type ToolCallHook = (tool: string) => void;

function tool<S extends z.ZodRawShape>(server: McpServer, onToolCall: ToolCallHook | undefined, name: string, description: string, shape: S, fn: (args: z.objectOutputType<S, z.ZodTypeAny>) => Promise<unknown>) {
  server.registerTool(name, { description, inputSchema: shape, annotations: { readOnlyHint: !name.startsWith("track") } }, (async (args: any) => {
    onToolCall?.(name);
    try {
      return text(await fn(args));
    } catch (e: any) {
      return { ...text({ error: e?.message ?? String(e) }), isError: true };
    }
  }) as any);
}

async function details(s: Store, id: string, cc: string) {
  const d: any = s === "apple" ? await appleDetails(id, cc) : await googleDetails(id, cc);
  try {
    recordSnapshot({ store: s, appId: d.appId, title: d.title, installs: d.installsEstimate, ratingCount: d.ratingCount, reviewCount: d.reviewCount, rating: d.rating, version: d.version });
  } catch {
    // Read-only filesystems (some hosts) just skip history.
  }
  return d;
}

export function createServer(hook?: ToolCallHook) {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "App Store and Google Play intelligence. Public tools work for any app. Tools starting with asc_ (App Store Connect) and play_ (Play Console) " +
        "return the owner's private numbers (real downloads, store visits, crashes) and need the user's credentials; call connection_status to see what is connected. " +
        "Apple never publishes download counts publicly: say so and use rating-count growth as a proxy. Google Play's public installsEstimate is an estimate from the store page.",
    },
  );

  // ---------- public data: any app ----------

  tool(server, hook, "search_apps", "Search the App Store and/or Google Play for apps by name or keyword.", {
    query: z.string(), store: z.enum(["apple", "google", "both"]).default("both"), country, limit: z.number().int().min(1).max(50).default(10),
  }, async ({ query, store: s, country: cc, limit }) => {
    const [apple, google] = await Promise.all([
      s !== "google" ? appleSearch(query, cc, limit).catch((e) => ({ error: e.message })) : undefined,
      s !== "apple" ? googleSearch(query, cc, limit).catch((e) => ({ error: e.message })) : undefined,
    ]);
    return { apple, google };
  });

  tool(server, hook, "get_app_details", "Public store metrics for one app: installs (Google Play), rating, rating count, version, release notes. Also saves a snapshot so trends build up over time.", {
    store, appId, country,
  }, ({ store: s, appId: id, country: cc }) => details(s, id, cc));

  tool(server, hook, "compare_apps", "Side-by-side public metrics for several apps (any mix of stores).", {
    apps: z.array(z.object({ store, appId })).min(2).max(10), country,
  }, async ({ apps, country: cc }) => Promise.all(apps.map((a) => details(a.store, a.appId, cc).catch((e) => ({ ...a, error: e.message })))));

  tool(server, hook, "get_reviews", "Recent public reviews plus a debugging summary: top complaint themes, ratings by app version, versions that look like regressions, sentiment trend.", {
    store, appId, country, count: z.number().int().min(10).max(500).default(150), includeRawReviews: z.boolean().default(false),
  }, async ({ store: s, appId: id, country: cc, count, includeRawReviews }) => {
    const numericId = s === "apple" && !/^\d+$/.test(id) ? (await appleDetails(id, cc)).appId : id;
    const reviews = s === "apple" ? await appleReviews(numericId, cc, count) : await googleReviews(id, cc, count);
    const note = s === "apple" ? "Apple's public sources expose only recent or featured reviews for one country. For every review in every territory, connect App Store Connect and use asc_reviews." : undefined;
    return { note, summary: analyzeReviews(reviews), reviews: includeRawReviews ? reviews : reviews.slice(0, 10) };
  });

  tool(server, hook, "get_top_charts", "Current top charts. Apple: top-free / top-paid. Google: top-free / top-paid / top-grossing, optionally by category (e.g. GAME, FINANCE).", {
    store, chart: z.enum(["top-free", "top-paid", "top-grossing"]).default("top-free"), country, limit: z.number().int().min(1).max(100).default(25), category: z.string().optional(),
  }, async ({ store: s, chart, country: cc, limit, category }) => {
    if (s === "apple") {
      if (chart === "top-grossing") throw new Error("Apple's public charts feed only offers top-free and top-paid.");
      return appleTopCharts(chart, cc, limit);
    }
    return googleTopCharts(chart, cc, limit, category);
  });

  tool(server, hook, "track_app", "Add an app to the watchlist and take a snapshot now. Snapshots are what get_trend uses to tell whether downloads are rising or falling.", {
    store, appId, country,
  }, async ({ store: s, appId: id, country: cc }) => {
    const d = await details(s, id, cc);
    return { tracking: addToWatchlist(s, d.appId, cc), snapshot: d };
  });

  tool(server, hook, "refresh_watchlist", "Take a fresh snapshot of every tracked app (run daily, e.g. from a scheduled task).", {}, async () => {
    const list = getWatchlist();
    return Promise.all(list.map((w) => details(w.store, w.appId, w.country).then((d) => ({ ...w, title: d.title, ok: true })).catch((e) => ({ ...w, error: e.message }))));
  });

  tool(server, hook, "get_trend", "Is the app growing or shrinking? Compares saved snapshots: install growth per day (Google) or rating-count growth per day (Apple), momentum and rating change.", {
    store, appId,
  }, async ({ store: s, appId: id }) => {
    const resolved = s === "apple" && !/^\d+$/.test(id) ? (await appleDetails(id)).appId : id;
    return trendFor(s, resolved);
  });

  // ---------- owner data: the user's own accounts ----------

  tool(server, hook, "connection_status", "Which store accounts are connected, and whether their credentials actually work. Use this first when debugging setup.", {}, async () => {
    const out: any = { publicData: "always available" };
    out.appStoreConnect = ascConfigured()
      ? await ascListApps().then((apps) => ({ connected: true, apps, vendorNumberSet: !!process.env.ASC_VENDOR_NUMBER })).catch((e) => ({ connected: false, error: e.message }))
      : { connected: false, howTo: "Create an API key in App Store Connect > Users and Access > Integrations, then set ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PATH, ASC_VENDOR_NUMBER." };
    out.googlePlayConsole = playConfigured()
      ? await playListReports("stats/installs/").then((f) => ({ connected: true, bucket: process.env.PLAY_REPORTS_BUCKET, reportFiles: f.length })).catch((e) => ({ connected: true, bucketCheck: e.message }))
      : { connected: false, howTo: "Create a service account in Google Cloud, invite its email in Play Console > Users and permissions, then set GOOGLE_APPLICATION_CREDENTIALS and PLAY_REPORTS_BUCKET." };
    return out;
  });

  tool(server, hook, "asc_list_apps", "[App Store Connect] List the apps in the connected Apple developer account.", {}, () => ascListApps());

  tool(server, hook, "asc_downloads", "[App Store Connect] Real daily downloads (first-time, redownloads, updates, in-app purchases), top countries, devices and trend direction. Up to 92 days.", {
    startDate: day, endDate: day, appId: z.string().optional().describe("Apple app id to filter to; omit for all apps"), sku: z.string().optional(),
  }, (a) => ascDownloads(a));

  tool(server, hook, "asc_store_engagement", "[App Store Connect] Store visits: impressions and product page views by day and by source (search, browse, web referrer...). First run enables Apple's analytics reports, which then take 1-2 days.", {
    appId: z.string(), maxDays: z.number().int().min(1).max(60).default(14),
  }, ({ appId: id, maxDays }) => ascStoreEngagement(id, maxDays));

  tool(server, hook, "asc_reviews", "[App Store Connect] All customer reviews across every territory (not just one country), with reply status and a debugging summary.", {
    appId: z.string(), count: z.number().int().min(10).max(1000).default(200),
  }, async ({ appId: id, count }) => {
    const reviews = await ascReviews(id, count);
    return { summary: analyzeReviews(reviews), reviews: reviews.slice(0, 15) };
  });

  tool(server, hook, "play_installs", "[Play Console] Real daily installs, uninstalls and active devices from Play's report bucket, with trends. Or break down by country / app_version / os_version / device.", {
    packageName: z.string(), startMonth: month, endMonth: month,
    dimension: z.enum(["overview", "country", "app_version", "os_version", "device"]).default("overview"), bucket: z.string().optional(),
  }, (a) => playInstalls(a));

  tool(server, hook, "play_store_visits", "[Play Console] Store listing visitors, installers and conversion rate, by acquisition channel or country, with trends.", {
    packageName: z.string(), startMonth: month, endMonth: month, dimension: z.enum(["channel", "country"]).default("channel"), bucket: z.string().optional(),
  }, (a) => playStoreVisits(a));

  tool(server, hook, "play_vitals", "[Play Console] Crash and ANR rates (Android vitals) over time or per version code, plus the top error clusters. Use when debugging a bad release or a drop in ratings.", {
    packageName: z.string(), days: z.number().int().min(7).max(90).default(28), byVersion: z.boolean().default(false),
  }, ({ packageName, days, byVersion }) => playVitals(packageName, days, byVersion));

  tool(server, hook, "play_reviews", "[Play Console] Reviews from the last week with reply status and a debugging summary (Play's API only returns recent reviews with text).", {
    packageName: z.string(), count: z.number().int().min(10).max(500).default(100),
  }, async ({ packageName, count }) => {
    const reviews = await playReviews(packageName, count);
    return { summary: analyzeReviews(reviews), reviews: reviews.slice(0, 15) };
  });

  tool(server, hook, "play_list_reports", "[Play Console] List report files in the Play reports bucket, to see which months and dimensions exist.", {
    prefix: z.string().default("stats/installs/"), bucket: z.string().optional(),
  }, ({ prefix, bucket }) => playListReports(prefix, bucket));

  return server;
}
