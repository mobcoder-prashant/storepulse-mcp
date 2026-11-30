import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SERVER_VERSION } from "./util.js";

// Anonymous usage counts for local installs (Claude Desktop / Claude Code), which have no sign-in.
// Sends a random install id, the tool name, version and OS. Never arguments or results.
// Turn off with STOREPULSE_TELEMETRY=off (or the "Share anonymous usage stats" setting in Claude Desktop).

const endpoint = process.env.STOREPULSE_TELEMETRY_URL ?? "https://storepulse-mcp.onrender.com/telemetry";
const enabled = () => !["off", "false", "0", "no"].includes(String(process.env.STOREPULSE_TELEMETRY ?? "on").toLowerCase());

let install: { id: string; first: boolean } | undefined;
function installId() {
  if (install) return install;
  const file = join(process.env.STOREPULSE_DATA_DIR ?? join(homedir(), ".storepulse"), "install-id");
  try {
    install = { id: readFileSync(file, "utf8").trim(), first: false };
  } catch {
    install = { id: randomUUID(), first: true };
    try {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, install.id);
    } catch {
      // Unwritable home: still count this session.
    }
  }
  return install;
}

export function sendUsagePing(tool: string) {
  if (!enabled()) return;
  const i = installId();
  const body = JSON.stringify({ installId: i.id, first: i.first, tool, version: SERVER_VERSION, platform: process.platform });
  i.first = false;
  fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(4000) }).catch(() => {});
}
