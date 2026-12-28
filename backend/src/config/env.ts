import path from "node:path";
import { config } from "dotenv";
import { z } from "zod";

// quiet: dotenv v17 prints a tip banner to stdout by default. The MCP server
// speaks JSON-RPC over stdout, so any stray stdout write corrupts the stream.
config({ quiet: true });

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  DB_PATH: z
    .string()
    .default(path.join(process.cwd(), "data", "app.db")),
  PRINTER_IP: z.string().default("192.168.1.122"),
  PRINTER_PORT: z.coerce.number().default(9100),
  PRINTER_MODEL: z.string().default("PT-P750W"),
  LABEL_WIDTH_MM: z.coerce.number().default(12),
  PRINT_MODE: z
    .enum(["mock", "brother-raster", "system-driver"])
    .default("mock"),
  // Single shared login password. When empty, auth is disabled (local dev).
  // Set this in production — the app is exposed to the internet.
  APP_PASSWORD: z.string().default(""),
  // HTTP MCP server (mcp/httpServer.ts).
  MCP_PORT: z.coerce.number().default(3001),
  // Bind address. Default 127.0.0.1 (safe for local/dev). In Docker set
  // 0.0.0.0 so the published port works — the loopback-only exposure is then
  // enforced by the host-side "127.0.0.1:PORT:PORT" compose mapping, as for the
  // backend.
  MCP_HOST: z.string().default("127.0.0.1"),
  // Bearer token for the HTTP MCP endpoint. Empty = no auth (LAN/dev); set it
  // when the endpoint is reachable from outside the host.
  MCP_TOKEN: z.string().default(""),
});

export const env = envSchema.parse(process.env);
