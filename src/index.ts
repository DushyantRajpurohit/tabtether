#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRequire } from "node:module";
import { Bridge } from "./bridge.js";
import { configDir, getPort, loadOrCreateToken } from "./config.js";
import { registerTools } from "./tools.js";
import { installExtension } from "./extension.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const HELP = `tabtether ${version}: let any MCP agent use your real Chrome.

Usage:
  tabtether               Run the MCP server on stdio (what your agent config calls)
  tabtether extension     Put the Chrome extension in a fixed folder and show how to load it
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

  if (argv[0] === "extension") {
    const { dir, version: v, previous } = installExtension();
    const updated = previous !== undefined;
    console.log(
      updated
        ? `Updated the tabtether extension ${previous} -> ${v} in:
  ${dir}

In chrome://extensions, click the reload arrow on the tabtether card. That's it.`
        : `Put the tabtether extension ${v} in:
  ${dir}

` +
            `Load it in Chrome (once):
` +
            `  1. Open chrome://extensions
` +
            `  2. Turn on Developer mode (top right)
` +
            `  3. Click "Load unpacked" and pick the folder above

` +
            `Then pair it: click the tabtether icon in the toolbar and paste this token:
  ${token}`,
    );
    return;
  }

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
