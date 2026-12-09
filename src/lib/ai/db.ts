/**
 * Isolated Drizzle client for AI Copilot tables only.
 * Uses the same POSTGRES_URL as Hub, but does not import the main schema.ts
 * (which is dirty Clover/QBO WIP on main working tree).
 */
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { aiCopilotSchema } from "@/server/db/schema/ai-copilot";

export type AiCopilotDb = PostgresJsDatabase<typeof aiCopilotSchema>;

let queryClient: ReturnType<typeof postgres> | null = null;
let dbSingleton: AiCopilotDb | null = null;

export function getAiDb(): AiCopilotDb {
  if (dbSingleton) return dbSingleton;
  const url = process.env.POSTGRES_URL;
  if (!url) {
    throw new Error("POSTGRES_URL is not set");
  }
  queryClient = postgres(url, {
    prepare: false,
    max: Number(process.env.POSTGRES_POOL_MAX) || 8,
    idle_timeout: 20,
    connect_timeout: 10,
  });
  dbSingleton = drizzle(queryClient, { schema: aiCopilotSchema });
  return dbSingleton;
}

export async function closeAiDb(): Promise<void> {
  if (queryClient) {
    await queryClient.end({ timeout: 5 });
    queryClient = null;
    dbSingleton = null;
  }
}
