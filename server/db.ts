import postgres from "postgres";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not configured");

// Neon pooled connection string is recommended for serverless deployments.
export const sql = postgres(connectionString, {
  max: 1,
  idle_timeout: 20,
  connect_timeout: 15,
  prepare: false,
  ssl: "require"
});

export async function ensureDatabaseReady() {
  await sql`SELECT 1`;
}
