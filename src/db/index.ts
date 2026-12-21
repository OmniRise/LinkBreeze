import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import * as schema from "./schema";
import * as path from "path";
import * as fs from "fs";

const dbPath = process.env.DATABASE_PATH || path.join(process.cwd(), "data", "linkbreeze.db");
const dbDir = path.dirname(dbPath);

// Ensure the data directory exists
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

// bun:sqlite embeds the same SQLite core better-sqlite3 used. The pragmas
// keep identical semantics: WAL (readers never block the writer), FK
// enforcement, and a busy_timeout so a second writer waits for the WAL lock
// instead of throwing SQLITE_BUSY (relevant for `next build` page-data
// workers and migrations alongside a running server).
const sqlite = new Database(dbPath);
sqlite.exec("PRAGMA journal_mode = WAL");
sqlite.exec("PRAGMA foreign_keys = ON");
sqlite.exec("PRAGMA busy_timeout = 5000");
// better-sqlite3 ships SQLite compiled with WAL-synchronous=NORMAL as a build
// default; bun:sqlite embeds stock SQLite (FULL). Match the default every node
// install has been running with, or every autocommit write pays an fsync
// (~290 writes/s vs ~12k/s on this hardware).
sqlite.exec("PRAGMA synchronous = NORMAL");

export const db = drizzle(sqlite, { schema });
export { sqlite };
export { schema };
