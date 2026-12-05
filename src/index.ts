#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRequire } from "node:module";
import { Bridge } from "./bridge.js";
import { configDir, getPort, loadOrCreateToken } from "./config.js";
import { registerTools } from "./tools.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const HELP = `tabtether ${version}: let any MCP agent use your real Chrome.

Usage:
  tabtether               Run the MCP server on stdio (what your agent config calls)
  tabtether token         Print the pairing token to paste into the extension
  tabtether --port <n>    Use another port (default 47821, or TABTETHER_PORT)

Config lives in ${configDir()}.`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return;
  }
  if (argv.includes("--version")) {
    console.log(version);
    return;
  }
  const port = getPort(argv);
  const token = loadOrCreateToken();

  if (argv[0] === "token") {
    console.log(token);
    if (port !== 47821) console.error(`(port ${port})`);
    return;
  }

  const bridge = new Bridge(token, port);
  await bridge.start();

  const server = new McpServer({ name: "tabtether", version });
  registerTools(server, bridge);
  server.server.oninitialized = () => bridge.setClientName(server.server.getClientVersion()?.name);
  await server.connect(new StdioServerTransport());
  // stdout carries MCP; diagnostics go to stderr.
  console.error(
    bridge.role === "client"
      ? `tabtether ${version}: joined the session already running on 127.0.0.1:${port}`
      : `tabtether ${version}: listening for the extension on 127.0.0.1:${port}`,
  );

  const shutdown = () => {
    bridge.close();
    process.exit(0);
  };
  process.stdin.on("close", shutdown);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
