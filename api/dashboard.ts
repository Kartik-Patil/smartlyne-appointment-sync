import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sql } from "../server/db.js";
import { requireAdmin } from "../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!requireAdmin(req, res)) return;
  try {
    const [counts] = await sql`
      SELECT
        COUNT(*) FILTER (WHERE status='scheduled')::int AS scheduled,
        COUNT(*) FILTER (WHERE status='conflict')::int AS conflicts,
        COUNT(*) FILTER (WHERE status='failed')::int AS failed,
        COUNT(*) FILTER (WHERE starts_at >= NOW() AND status='scheduled')::int AS upcoming
      FROM appointments
    `;
    const [lastRun] = await sql`
      SELECT id, trigger_source, status, messages_found, appointments_created,
        conflicts_found, errors, started_at, finished_at
      FROM sync_runs ORDER BY started_at DESC LIMIT 1
    `;
    const [account] = await sql`SELECT email, connected_at FROM google_accounts ORDER BY connected_at DESC LIMIT 1`;
    const [lastScan] = await sql`SELECT value FROM system_settings WHERE key='last_scan_at' LIMIT 1`;
    return res.status(200).json({
      counts,
      lastRun: lastRun || null,
      account: account || null,
      lastScanAt: lastScan?.value || null
    });
  } catch (error: any) {
    return res.status(500).json({ error: error?.message || "Could not load dashboard" });
  }
}
