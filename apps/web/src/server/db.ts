import { createDb, type Db } from "@aihub/db";

const g = globalThis as { __aihubDb?: Db };

/** Info: (20261219 - Luphia) 每個程序共用一個連線池 */
export function db(): Db {
  if (!g.__aihubDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required");
    g.__aihubDb = createDb(url, { max: 5 }).db;
  }
  return g.__aihubDb;
}
