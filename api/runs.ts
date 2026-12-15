import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sql } from "../server/db.js";
import { applySecurityHeaders, requireAdmin } from "../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applySecurityHeaders(res);
  if (!requireAdmin(req, res)) return;
  try {
    const rows = await sql`
      SELECT id, trigger_source, status, messages_found, appointments_created, conflicts_found,
        messages_skipped, errors, started_at, finished_at, details
      FROM sync_runs ORDER BY started_at DESC LIMIT 50
    `;
    return res.status(200).json({ runs: rows });
  } catch (error: any) {
    return res.status(500).json({ error: error?.message || "Could not load scan history" });
  }
}
