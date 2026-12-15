import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sql } from "../server/db.js";
import { requireAdmin } from "../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!requireAdmin(req, res)) return;
  try {
    const rows = await sql`
      SELECT id, client_name, company_name, client_email, client_phone, appointment_type,
        starts_at, ends_at, meeting_link, calendar_event_id, status, conflict_event_summary
      FROM appointments
      ORDER BY starts_at DESC
      LIMIT 100
    `;
    return res.status(200).json({ appointments: rows });
  } catch (error: any) {
    return res.status(500).json({ error: error?.message || "Could not load appointments" });
  }
}
