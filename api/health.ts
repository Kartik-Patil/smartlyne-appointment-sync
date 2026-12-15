import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sql } from "../server/db.js";
import { getGoogleAuthStatus } from "../server/google/client.js";
import { applySecurityHeaders } from "../server/security.js";

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  applySecurityHeaders(res);
  try {
    await sql`SELECT 1`;
    const rows = await sql`SELECT email FROM google_accounts ORDER BY connected_at DESC LIMIT 1`;
    const authError = await getGoogleAuthStatus().catch(() => null);
    return res.status(200).json({
      status: "ok",
      database: "connected",
      googleConnected: rows.length > 0,
      reconnectRequired: Boolean(authError)
    });
  } catch {
    return res.status(503).json({ status: "error", database: "unavailable" });
  }
}
