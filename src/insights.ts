// Turns a pile of reviews into something debuggable: issue themes, bad versions, rating drift.

export interface NormalizedReview {
  id?: string;
  date?: string;
  score: number;
  title?: string;
  text: string;
  version?: string;
  author?: string;
  thumbsUp?: number;
  replied?: boolean;
  territory?: string;
}

const THEMES: Record<string, RegExp> = {
  "crash / freeze": /\b(crash\w*|freez\w*|force clos\w*|keeps closing|stuck|hang\w*|black screen|white screen)\b/i,
  "login / account": /\b(log ?in|sign ?in|password|otp|verification|account|authenticat\w*|logged out)\b/i,
  "performance / slow": /\b(slow|lag\w*|loading|takes forever|sluggish|performance)\b/i,
  "bugs / broken feature": /\b(bug\w*|glitch\w*|broken|doesn'?t work|not working|error|fix)\b/i,
  "after update": /\b(update|updated|new version|latest version)\b/i,
  "payments / subscription": /\b(subscri\w*|payment|charged|refund|billing|price|expensive|paywall)\b/i,
  "ads": /\b(ads?|advert\w*|commercials?)\b/i,
  "network / sync": /\b(connect\w*|network|offline|sync\w*|server|internet)\b/i,
  "battery / storage": /\b(battery|drain\w*|storage|space|heat\w*)\b/i,
  "notifications": /\b(notif\w*|push|alerts?)\b/i,
  "UI / usability": /\b(ui|design|confusing|interface|layout|dark mode|font)\b/i,
};

export function analyzeReviews(reviews: NormalizedReview[]) {
  if (reviews.length === 0) return { reviewCount: 0, note: "No reviews returned." };

  const avg = (rs: NormalizedReview[]) => (rs.length ? Math.round((rs.reduce((s, r) => s + r.score, 0) / rs.length) * 100) / 100 : null);
  const negative = reviews.filter((r) => r.score <= 2);

  const themes = Object.entries(THEMES)
    .map(([theme, re]) => {
      const hits = negative.filter((r) => re.test(`${r.title ?? ""} ${r.text}`));
      return { theme, negativeMentions: hits.length, shareOfNegative: negative.length ? Math.round((hits.length / negative.length) * 100) + "%" : "0%", examples: hits.slice(0, 2).map((r) => r.text.slice(0, 200)) };
    })
    .filter((t) => t.negativeMentions > 0)
    .sort((a, b) => b.negativeMentions - a.negativeMentions);

  const byVersion = new Map<string, NormalizedReview[]>();
  for (const r of reviews) {
    if (!r.version) continue;
    byVersion.set(r.version, [...(byVersion.get(r.version) ?? []), r]);
  }
  const overall = avg(reviews)!;
  const versions = [...byVersion.entries()]
    .map(([version, rs]) => ({ version, reviews: rs.length, avgScore: avg(rs), oneStarShare: Math.round((rs.filter((r) => r.score === 1).length / rs.length) * 100) + "%" }))
    .sort((a, b) => b.reviews - a.reviews)
    .slice(0, 8);
  const suspectVersions = versions.filter((v) => v.reviews >= 5 && v.avgScore !== null && v.avgScore < overall - 0.5).map((v) => v.version);

  const dated = reviews.filter((r) => r.date).sort((a, b) => +new Date(a.date!) - +new Date(b.date!));
  const half = Math.floor(dated.length / 2);
  const older = avg(dated.slice(0, half));
  const recent = avg(dated.slice(half));

  const dist = [1, 2, 3, 4, 5].map((s) => ({ stars: s, count: reviews.filter((r) => r.score === s).length }));

  return {
    reviewCount: reviews.length,
    dateRange: dated.length ? { from: dated[0].date, to: dated[dated.length - 1].date } : undefined,
    averageScore: overall,
    starDistribution: dist,
    sentimentTrend: older !== null && recent !== null ? { olderHalfAvg: older, recentHalfAvg: recent, direction: recent - older > 0.2 ? "improving" : older - recent > 0.2 ? "worsening" : "stable" } : undefined,
    negativeReviewCount: negative.length,
    topIssues: themes.slice(0, 6),
    versions,
    suspectVersions: suspectVersions.length ? suspectVersions : undefined,
    unansweredNegative: reviews.some((r) => r.replied !== undefined) ? negative.filter((r) => !r.replied).length : undefined,
  };
}
