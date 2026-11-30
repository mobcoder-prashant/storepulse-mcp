import { gunzipSync } from "node:zlib";

export const SERVER_NAME = "storepulse";
export const SERVER_VERSION = "0.2.0";

export type Store = "apple" | "google";

export async function getJson<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "user-agent": `${SERVER_NAME}/${SERVER_VERSION}`, ...(init?.headers ?? {}) } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${new URL(url).host}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

/** Decodes report files: handles gzip, UTF-16LE (Play Console CSVs) and UTF-8. */
export function decodeReport(buf: Buffer): string {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString("utf8");
  return buf.toString("utf8");
}

/** Parses CSV or TSV (auto-detected from the header line) into row objects. */
export function parseDelimited(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) return [];
  const sep = lines[0].includes("\t") ? "\t" : ",";
  const split = (line: string) => {
    if (sep === "\t") return line.split("\t");
    const out: string[] = [];
    let cur = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') quoted = false;
        else cur += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") { out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out;
  };
  const header = split(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = split(line);
    return Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? "").trim()]));
  });
}

export const num = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/[,%]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

export function isoDate(d: Date) {
  return d.toISOString().slice(0, 10);
}

export function dateRange(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = new Date(start + "T00:00:00Z"); d <= new Date(end + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) out.push(isoDate(d));
  return out;
}

export function monthRange(start: string, end: string): string[] {
  const out: string[] = [];
  let [y, m] = start.split("-").map(Number);
  const [ey, em] = end.split("-").map(Number);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}${String(m).padStart(2, "0")}`);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

/** Compares the average of the most recent half of a series with the older half. */
export function direction(values: number[]) {
  if (values.length < 2) return { direction: "not enough data", changePct: null as number | null };
  const half = Math.floor(values.length / 2);
  const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / (a.length || 1);
  const older = avg(values.slice(0, half));
  const recent = avg(values.slice(values.length - half));
  const changePct = older === 0 ? (recent > 0 ? 100 : 0) : ((recent - older) / older) * 100;
  const dir = Math.abs(changePct) < 5 ? "flat" : changePct > 0 ? "increasing" : "decreasing";
  return { direction: dir, changePct: Math.round(changePct * 10) / 10, olderAvg: Math.round(older * 100) / 100, recentAvg: Math.round(recent * 100) / 100 };
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}
