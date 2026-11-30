#!/usr/bin/env node
import { createServer as createHttpServer } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.js";
import { SERVER_NAME, SERVER_VERSION } from "./util.js";

// Claude Desktop passes optional settings the user left blank as empty or unexpanded "${user_config.x}" values.
for (const [k, v] of Object.entries(process.env)) if (v === "" || v?.startsWith("${user_config.")) delete process.env[k];

// stdio (default): run locally from Claude Desktop / Claude Code; credentials stay on the user's machine.
// --http: remote connector for claude.ai (Settings > Connectors > Add custom connector), served at /mcp.

if (process.argv.includes("--http") || process.env.MCP_TRANSPORT === "http") {
  const port = Number(process.env.PORT ?? 8787);
  createHttpServer(async (req, res) => {
    if (req.url === "/" || req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name: SERVER_NAME, version: SERVER_VERSION, mcp: "/mcp" }));
      return;
    }
    if (!req.url?.startsWith("/mcp")) {
      res.writeHead(404).end();
      return;
    }
    // Stateless: a fresh server per request, so many users can share one deployment.
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }).listen(port, () => console.error(`${SERVER_NAME} MCP listening on http://localhost:${port}/mcp`));
} else {
  await createServer().connect(new StdioServerTransport());
}
