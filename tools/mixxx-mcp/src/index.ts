#!/usr/bin/env node
// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// MCP server that lets Claude DJ with Mixxx. Runs over stdio.
//
// Environment: MIXXX_HOST (127.0.0.1), MIXXX_PORT (47800), MIXXX_TOKEN,
// MIXXX_DB (path to mixxxdb.sqlite; detected automatically).

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { MixxxClient } from "./client.js";
import { Library } from "./library.js";
import { createServer } from "./server.js";

const client = new MixxxClient({
  host: process.env.MIXXX_HOST,
  port: process.env.MIXXX_PORT ? Number(process.env.MIXXX_PORT) : undefined,
  token: process.env.MIXXX_TOKEN,
});
const library = new Library();
const { server } = createServer(client, library);
server.connect(new StdioServerTransport()).catch((error) => {
  console.error(error);
  process.exit(1);
});

// AI-generated code (Claude, an AI agent): end.
