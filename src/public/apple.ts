import { getJson } from "../util.js";
import type { NormalizedReview } from "../insights.js";

// Apple's public endpoints: iTunes Search/Lookup API, customer-review RSS and marketing-tools charts.
// Apple does not publish download counts; rating count is the best public proxy for growth.

export async function appleSearch(term: string, country = "us", limit = 10) {
  const data = await getJson(`https://itunes.apple.com/search?entity=software&term=${encodeURIComponent(term)}&country=${country}&limit=${limit}`);
  return data.results.map((r: any) => ({
    store: "apple",
    appId: String(r.trackId),
    bundleId: r.bundleId,
    title: r.trackName,
    developer: r.artistName,
    rating: r.averageUserRating,
    ratingCount: r.userRatingCount,
    price: r.formattedPrice,
    genre: r.primaryGenreName,
    url: r.trackViewUrl,
  }));
}

/** Accepts a numeric App Store id or a bundle id. */
export async function appleDetails(appId: string, country = "us") {
  const key = /^\d+$/.test(appId) ? "id" : "bundleId";
  const data = await getJson(`https://itunes.apple.com/lookup?${key}=${encodeURIComponent(appId)}&country=${country}`);
  const r = data.results?.[0];
  if (!r) throw new Error(`No App Store app found for ${appId} in ${country}`);
  return {
    store: "apple",
    appId: String(r.trackId),
    bundleId: r.bundleId,
    title: r.trackName,
    developer: r.artistName,
    rating: r.averageUserRating,
    ratingCount: r.userRatingCount,
    ratingCurrentVersion: r.averageUserRatingForCurrentVersion,
    ratingCountCurrentVersion: r.userRatingCountForCurrentVersion,
    version: r.version,
    currentVersionReleaseDate: r.currentVersionReleaseDate,
    firstReleased: r.releaseDate,
    releaseNotes: r.releaseNotes,
    price: r.formattedPrice,
    genres: r.genres,
    contentRating: r.contentAdvisoryRating,
    sizeMB: r.fileSizeBytes ? Math.round(Number(r.fileSizeBytes) / 1e6) : undefined,
    minimumOsVersion: r.minimumOsVersion,
    url: r.trackViewUrl,
    downloads: "Not published by Apple. Use ratingCount growth (track_app / get_trend) as a proxy, or connect App Store Connect for real numbers.",
  };
}

export async function appleReviews(appId: string, country = "us", count = 100): Promise<NormalizedReview[]> {
  const reviews: NormalizedReview[] = [];
  for (let page = 1; page <= 10 && reviews.length < count; page++) {
    let data: any;
    try {
      data = await getJson(`https://itunes.apple.com/${country}/rss/customerreviews/page=${page}/id=${appId}/sortby=mostrecent/json`);
    } catch {
      break;
    }
    const entries = data.feed?.entry;
    if (!entries) break;
    for (const e of Array.isArray(entries) ? entries : [entries]) {
      if (!e["im:rating"]) continue;
      reviews.push({
        id: e.id?.label,
        date: e.updated?.label,
        score: Number(e["im:rating"].label),
        title: e.title?.label,
        text: e.content?.label ?? "",
        version: e["im:version"]?.label,
        author: e.author?.name?.label,
      });
    }
  }
  if (reviews.length === 0) reviews.push(...(await appleWebReviews(appId, country)));
  return reviews.slice(0, count);
}

/** The review RSS feed is often empty now; the App Store web page still embeds a handful of featured reviews. */
async function appleWebReviews(appId: string, country: string): Promise<NormalizedReview[]> {
  const res = await fetch(`https://apps.apple.com/${country}/app/id${appId}?see-all=reviews`, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15" } });
  if (!res.ok) return [];
  const m = (await res.text()).match(/<script[^>]*id="serialized-server-data"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return [];
  const seen = new Map<string, NormalizedReview>();
  const walk = (o: any): void => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== "object") return;
    if (o.$kind === "Review" && o.id && !seen.has(o.id)) {
      seen.set(o.id, { id: o.id, date: o.date, score: Number(o.rating), title: o.title, text: o.contents ?? "", author: o.reviewerName, replied: !!o.response });
    }
    Object.values(o).forEach(walk);
  };
  try {
    walk(JSON.parse(m[1]));
  } catch {
    return [];
  }
  return [...seen.values()];
}

export async function appleTopCharts(chart: "top-free" | "top-paid", country = "us", limit = 25) {
  const data = await getJson(`https://rss.marketingtools.apple.com/api/v2/${country}/apps/${chart}/${limit}/apps.json`);
  return data.feed.results.map((r: any, i: number) => ({
    rank: i + 1,
    store: "apple",
    appId: r.id,
    title: r.name,
    developer: r.artistName,
    genres: r.genres?.map((g: any) => g.name),
    url: r.url,
  }));
}
