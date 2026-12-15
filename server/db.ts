import postgres from "postgres";

let client: ReturnType<typeof postgres> | null = null;

function getClient() {
  if (client) return client;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not configured");
  // Neon pooled connection string is recommended for serverless deployments.
  client = postgres(connectionString, {
    max: 1,
    idle_timeout: 20,
    connect_timeout: 15,
    prepare: false,
    ssl: "require"
  });
  return client;
}

export const sql: ReturnType<typeof postgres> = new Proxy((() => {}) as any, {
  apply(_target, thisArg, argArray) {
    return Reflect.apply(getClient() as any, thisArg, argArray);
  },
  get(_target, prop) {
    return Reflect.get(getClient() as any, prop);
  }
});

export async function ensureDatabaseReady() {
  await sql`SELECT 1`;
}
