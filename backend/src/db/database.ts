import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { env } from "../config/env.js";

const dbDir = path.dirname(env.DB_PATH);
fs.mkdirSync(dbDir, { recursive: true });

export const db = new Database(env.DB_PATH);
db.pragma("foreign_keys = ON");
// WAL lets the backend and the HTTP MCP server (separate processes sharing this
// file) read while one writes; busy_timeout makes a writer wait for a lock
// instead of throwing SQLITE_BUSY on contention.
db.pragma("journal_mode = WAL");
db.pragma("busy_timeout = 5000");
