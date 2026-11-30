import gplay from "google-play-scraper";
import type { NormalizedReview } from "../insights.js";

// Google Play has no official public API; these read the public store pages.
// Play shows an install bucket ("10M+") and the page also carries the exact install estimate (maxInstalls).

export async function googleSearch(term: string, country = "us", limit = 10) {
  const results = await gplay.search({ term, country, num: limit });
  return results.map((r) => ({
    store: "google",
    appId: r.appId,
    title: r.title,
    developer: r.developer,
    rating: r.score,
    price: r.free ? "Free" : r.priceText,
    url: r.url,
  }));
}

export async function googleDetails(appId: string, country = "us") {
  const r = await gplay.app({ appId, country });
  return {
    store: "google",
    appId: r.appId,
    title: r.title,
    developer: r.developer,
    installsBucket: r.installs,
    installsMin: r.minInstalls,
    installsEstimate: r.maxInstalls,
    rating: r.score,
    ratingCount: r.ratings,
    reviewCount: r.reviews,
    ratingHistogram: r.histogram,
    version: r.version,
    lastUpdated: r.updated ? new Date(r.updated).toISOString() : undefined,
    released: r.released,
    recentChanges: r.recentChanges,
    genre: r.genre,
    price: r.free ? "Free" : r.priceText,
    containsAds: r.adSupported,
    inAppPurchases: r.offersIAP,
    androidVersion: r.androidVersionText,
    contentRating: r.contentRating,
    url: r.url,
  };
}

export async function googleReviews(appId: string, country = "us", count = 100): Promise<NormalizedReview[]> {
  const res = await gplay.reviews({ appId, country, num: count, sort: (gplay as any).sort.NEWEST });
  return res.data.map((r) => ({
    id: r.id,
    date: r.date,
    score: r.score,
    title: r.title ?? undefined,
    text: r.text ?? "",
    version: r.version ?? undefined,
    author: r.userName,
    thumbsUp: r.thumbsUp,
    replied: !!r.replyText,
  }));
}

export async function googleTopCharts(chart: "top-free" | "top-paid" | "top-grossing", country = "us", limit = 25, category?: string) {
  const C = (gplay as any).collection;
  const collection = { "top-free": C.TOP_FREE, "top-paid": C.TOP_PAID, "top-grossing": C.GROSSING }[chart];
  const results = await gplay.list({ collection, country, num: limit, ...(category ? { category: category as any } : {}) });
  return results.map((r, i) => ({
    rank: i + 1,
    store: "google",
    appId: r.appId,
    title: r.title,
    developer: r.developer,
    rating: r.score,
    url: r.url,
  }));
}
