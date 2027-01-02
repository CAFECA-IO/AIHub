import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema";

export * as schema from "./schema";

export function createDb(databaseUrl: string, options: { max?: number } = {}) {
  const client = postgres(databaseUrl, { max: options.max ?? 10 });
  const db = drizzle(client, { schema });
  return {
    db,
    ping: async () => {
      await db.execute(sql`select 1`);
    },
    close: () => client.end({ timeout: 5 }),
  };
}

export type Db = ReturnType<typeof createDb>["db"];

/** Info: (20261219 - Luphia) 套用 migrationsFolder 內尚未執行的 migration */
export async function runMigrations(databaseUrl: string, migrationsFolder: string): Promise<void> {
  const client = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    await client.end({ timeout: 5 });
  }
}
export * from "./queries";
export * from "./ledger";
export * from "./deposits";
export * from "./usage";
export * from "./admin";
export * from "./catalog";
export * from "./catalog-sync";
export * from "./internal";
export * from "./coupons";
export * from "./finance";
export * from "./plans";
export * from "./knowledge";
export * from "./agents";
export * from "./locutus";
export * from "./performance";
export * from "./health";
