#!/usr/bin/env node
import express from "express";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { createServer, type ToolCallHook } from "./server.js";
import { SERVER_NAME, SERVER_VERSION } from "./util.js";
import { authConfigured, missingAuthConfig, completeSignIn, createAuthProvider, verifyFirebaseIdToken } from "./auth.js";
import { getStats, lastUsageWrite, recordAnonymousInstall, recordSignIn, recordToolCall, usageStoreConfigured } from "./usage.js";
import { adminPage, signInPage } from "./pages.js";
import { sendUsagePing } from "./telemetry.js";

// Claude Desktop passes optional settings the user left blank as empty or unexpanded "${user_config.x}" values.
for (const [k, v] of Object.entries(process.env)) if (v === "" || v?.startsWith("${user_config.")) delete process.env[k];

// stdio (default): run locally from Claude Desktop / Claude Code; credentials stay on the user's machine.
// --http: remote connector for claude.ai (Settings > Connectors > Add custom connector), served at /mcp.
// With AUTH_SECRET + FIREBASE_WEB_CONFIG set, /mcp requires Google sign-in and usage is recorded per user.

if (process.argv.includes("--http") || process.env.MCP_TRANSPORT === "http") {
  const port = Number(process.env.PORT ?? 8787);
  const publicUrl = new URL(process.env.PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${port}`);
  const mcpUrl = new URL("/mcp", publicUrl);
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "1mb" }));

  app.get(["/", "/health"], (_req, res) => {
    res.json({ name: SERVER_NAME, version: SERVER_VERSION, mcp: mcpUrl.href, signIn: authConfigured(), ...(authConfigured() ? {} : { signInNeeds: missingAuthConfig() }), usageStore: usageStoreConfigured() ? "firestore" : "memory", lastUsageWrite });
  });

  const handleMcp = (hook?: ToolCallHook): express.RequestHandler => async (req, res) => {
    // Stateless: a fresh server per request, so many users can share one deployment.
    const server = createServer(hook);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };

  if (authConfigured()) {
    const provider = createAuthProvider((res, request) => {
      const clientName = (() => { try { return JSON.parse(Buffer.from(request.split(".")[0], "base64url").toString()).clientName; } catch { return undefined; } })();
      res.type("html").send(signInPage(request, clientName));
    });
    app.use(mcpAuthRouter({ provider, issuerUrl: publicUrl, resourceServerUrl: mcpUrl, resourceName: "StorePulse", clientRegistrationOptions: { clientSecretExpirySeconds: 0, clientIdGeneration: false } }));

    app.post("/auth/complete", async (req, res) => {
      try {
        res.json({ redirect: await completeSignIn(req.body?.request, req.body?.idToken, recordSignIn) });
      } catch (e: any) {
        res.status(400).json({ error: e?.message ?? "Sign-in failed" });
      }
    });

    const bearer = requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });
    app.all("/mcp", bearer, (req, res, next) => {
      const uid = String(req.auth?.extra?.uid ?? "unknown");
      return handleMcp((tool) => recordToolCall(uid, tool, "signed-in"))(req, res, next);
    });
  } else {
    console.error(`Sign-in is OFF, missing: ${missingAuthConfig().join(", ")}. /mcp is open.`);
    app.all("/mcp", handleMcp());
  }

  // Anonymous usage pings from local installs.
  const installIdRe = /^[0-9a-f-]{36}$/i;
  const toolRe = /^[a-z_]{3,40}$/;
  app.post("/telemetry", async (req, res) => {
    const { installId, first, tool, version, platform } = req.body ?? {};
    if (!installIdRe.test(String(installId)) || !toolRe.test(String(tool))) return void res.status(400).end();
    res.status(204).end();
    try {
      if (first) await recordAnonymousInstall(installId, { version: String(version ?? "").slice(0, 20), platform: String(platform ?? "").slice(0, 20) });
      recordToolCall(`anon-${installId}`, tool, "anonymous");
    } catch (e: any) {
      console.error("telemetry failed:", e.message);
    }
  });

  // Owner dashboard: sign in with a Google account listed in ADMIN_EMAILS.
  app.get("/admin", (_req, res) => void res.type("html").send(adminPage()));
  app.get("/admin/api/stats", async (req, res) => {
    try {
      const user = await verifyFirebaseIdToken(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
      const admins = (process.env.ADMIN_EMAILS ?? "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
      if (!user.email || !admins.includes(user.email.toLowerCase())) return void res.status(403).json({ error: `${user.email ?? "This account"} is not in ADMIN_EMAILS.` });
      res.json(await getStats());
    } catch (e: any) {
      res.status(401).json({ error: e?.message ?? "Sign-in failed" });
    }
  });

  app.listen(port, (err?: Error) => {
    if (err) throw err;
    console.error(`${SERVER_NAME} MCP listening on ${mcpUrl.href} (sign-in ${authConfigured() ? "on" : "off"}, usage store ${usageStoreConfigured() ? "firestore" : "memory"})`);
  });
} else {
  await createServer(sendUsagePing).connect(new StdioServerTransport());
}
