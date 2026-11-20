import { fileURLToPath } from "node:url";
import { runMigrations } from "./index";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}
await runMigrations(url, fileURLToPath(new URL("../migrations", import.meta.url)));
console.log("migrations applied");
