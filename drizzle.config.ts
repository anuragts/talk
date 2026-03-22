import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./packages/storage/src/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  dbCredentials: {
    url: Bun.env.TALK_DB ?? Bun.env.DB_PATH ?? "./talk.db",
  },
});
