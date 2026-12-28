// WolfTag MCP server — Streamable HTTP transport.
//
// For running on the server (Docker on bhout-gateway-2) alongside the backend,
// so a remote MCP client can reach the SAME database and printer the app uses.
// Tools are defined in ./tools.ts and shared with the stdio variant.
//
// Transport: MCP Streamable HTTP, stateful. One MCP session per client,
// identified by the `mcp-session-id` header:
//   POST /mcp   — client→server JSON-RPC messages (an `initialize` opens a session)
//   GET  /mcp   — server→client SSE stream for an existing session
//   DELETE /mcp — ends a session
//
// Bound to 127.0.0.1 and reached only via the host nginx, exactly like the
// backend. When MCP_TOKEN is set, every /mcp request needs
// `Authorization: Bearer <token>`.

import express, { type Request, type Response } from "express";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

import { env } from "../config/env.js";
import "../db/runMigrations.js";
import { createWolftagMcpServer } from "./tools.js";

// One live transport per MCP session id.
const transports: Record<string, StreamableHTTPServerTransport> = {};

// Constant-time bearer-token check. Empty MCP_TOKEN disables auth (LAN/dev).
function authorized(req: Request): boolean {
  if (!env.MCP_TOKEN) return true;
  const header = req.headers.authorization ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(env.MCP_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

function unauthorized(res: Response): void {
  res.status(401).json({
    jsonrpc: "2.0",
    error: { code: -32001, message: "Não autorizado." },
    id: null,
  });
}

const app = express();
app.use(express.json());

app.get("/healthz", (_req, res) => {
  res.json({ ok: true, sessions: Object.keys(transports).length });
});

// ── POST /mcp — incoming JSON-RPC (opens a session on `initialize`) ────────────
app.post("/mcp", async (req, res) => {
  if (!authorized(req)) return unauthorized(res);

  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  let transport = sessionId ? transports[sessionId] : undefined;

  if (!transport) {
    if (sessionId) {
      // A session id was sent but we have no such session (e.g. after a restart).
      res.status(404).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Sessão desconhecida." },
        id: null,
      });
      return;
    }
    if (!isInitializeRequest(req.body)) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Sem sessão: a primeira mensagem tem de ser initialize." },
        id: null,
      });
      return;
    }

    // New session: fresh transport + server, registered once the id is issued.
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        transports[sid] = transport!;
      },
    });
    transport.onclose = () => {
      if (transport!.sessionId) delete transports[transport!.sessionId];
    };

    const server = createWolftagMcpServer();
    await server.connect(transport);
  }

  await transport.handleRequest(req, res, req.body);
});

// ── GET (SSE stream) and DELETE (end session) for an existing session ──────────
async function handleExistingSession(req: Request, res: Response): Promise<void> {
  if (!authorized(req)) return unauthorized(res);
  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  const transport = sessionId ? transports[sessionId] : undefined;
  if (!transport) {
    res.status(400).send("Sessão em falta ou inválida.");
    return;
  }
  await transport.handleRequest(req, res);
}

app.get("/mcp", handleExistingSession);
app.delete("/mcp", handleExistingSession);

app.listen(env.MCP_PORT, env.MCP_HOST, () => {
  console.log(
    `WolfTag MCP (HTTP) a escutar em http://${env.MCP_HOST}:${env.MCP_PORT}/mcp` +
      (env.MCP_TOKEN ? " (auth: Bearer)" : " (sem auth)"),
  );
});
