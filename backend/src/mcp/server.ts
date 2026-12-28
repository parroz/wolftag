// WolfTag MCP server — stdio transport.
//
// Exposes the WolfTag shop-floor app over the Model Context Protocol so a local
// MCP client (Claude Desktop/Code on the same machine) can drive it. Tools are
// defined in ./tools.ts and shared with the HTTP variant (./httpServer.ts).
//
// It runs IN-PROCESS: same repositories, services and SQLite singleton as the
// Express backend. Opens the same database (env.DB_PATH) and runs migrations on
// startup, exactly like server.ts.
//
// stdio protocol note: the JSON-RPC stream travels over stdout, so ANYTHING
// written to stdout corrupts it. We redirect console.log -> stderr before any
// module can log (runMigrations logs on import) and load that module
// dynamically after the redirect is in place.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createWolftagMcpServer } from "./tools.js";

// Keep stdout clean for the JSON-RPC stream — all diagnostics go to stderr.
// This persists for the whole process, so any stray console.log in a service
// at call time is also caught.
console.log = (...args: unknown[]) => console.error(...args);

async function main() {
  // Ensure the schema exists (dynamic import so its startup log hits stderr).
  await import("../db/runMigrations.js");

  const server = createWolftagMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("WolfTag MCP server ready (stdio).");
}

main().catch((error) => {
  console.error("WolfTag MCP server failed to start:", error);
  process.exit(1);
});
