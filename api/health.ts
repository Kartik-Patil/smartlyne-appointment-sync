import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sql } from "../server/db.js";

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  try {
    await sql`SELECT 1`;
    const rows = await sql`SELECT email FROM google_accounts ORDER BY connected_at DESC LIMIT 1`;
    return res.status(200).json({ status: "ok", database: "connected", googleConnected: rows.length > 0 });
  } catch {
    return res.status(503).json({ status: "error", database: "unavailable" });
  }
}
