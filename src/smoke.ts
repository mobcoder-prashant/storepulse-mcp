// End-to-end check: starts the server over stdio and calls each public tool against the live stores.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { fileURLToPath } from "node:url";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "smoke", version: "0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("./index.js", import.meta.url))], env: { ...process.env } as any }));

const { tools } = await client.listTools();
console.log(`tools (${tools.length}):`, tools.map((t) => t.name).join(", "));

const calls: [string, Record<string, unknown>][] = [
  ["search_apps", { query: "spotify", limit: 2 }],
  ["get_app_details", { store: "google", appId: "com.spotify.music" }],
  ["get_app_details", { store: "apple", appId: "324684580" }],
  ["get_reviews", { store: "apple", appId: "324684580", count: 50 }],
  ["get_reviews", { store: "google", appId: "com.spotify.music", count: 50 }],
  ["get_top_charts", { store: "apple", limit: 3 }],
  ["get_top_charts", { store: "google", limit: 3 }],
  ["track_app", { store: "google", appId: "com.spotify.music" }],
  ["get_trend", { store: "google", appId: "com.spotify.music" }],
  ["connection_status", {}],
];

let failed = 0;
for (const [name, args] of calls) {
  const res: any = await client.callTool({ name, arguments: args });
  const body = res.content[0].text as string;
  if (res.isError) failed++;
  console.log(`\n=== ${name} ${JSON.stringify(args)} ${res.isError ? "FAILED" : "ok"}\n${body.slice(0, 700)}`);
}
await client.close();
process.exit(failed ? 1 : 0);
