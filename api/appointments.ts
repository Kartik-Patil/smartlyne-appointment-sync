import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sql } from "../server/db.js";
import { getGoogleClients, isGoogleAuthRevokedError, setGoogleAuthStatus } from "../server/google/client.js";
import { applySecurityHeaders, requireAdmin } from "../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applySecurityHeaders(res);
  if (!requireAdmin(req, res)) return;
  try {
    const rows = await sql`
      SELECT id, client_name, company_name, client_email, client_phone, appointment_type,
        starts_at, ends_at, meeting_link, calendar_event_id, status, conflict_event_summary
      FROM appointments
      ORDER BY starts_at DESC
      LIMIT 100
    `;
    const failedEmails = await sql`
      SELECT id, gmail_message_id, sender, subject, received_at, status, error_message
      FROM processed_emails
      WHERE status = 'failed'
      ORDER BY received_at DESC NULLS LAST, updated_at DESC
      LIMIT 25
    `;

    let calendarEvents: Array<{
      id: string;
      summary: string;
      start: string | null;
      end: string | null;
      isAllDay: boolean;
      location: string | null;
      meetingLink: string | null;
      busy: boolean;
    }> = [];

    try {
      const { calendar } = await getGoogleClients();
      const timeMin = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const timeMax = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();
      const result = await calendar.events.list({
        calendarId: "primary",
        timeMin,
        timeMax,
        singleEvents: true,
        orderBy: "startTime",
        maxResults: 50
      });
      const syncedIds = new Set(rows.map((r: any) => r.calendar_event_id).filter(Boolean));
      calendarEvents = (result.data.items || [])
        .filter((ev: any) => ev.status !== "cancelled" && ev.id && !syncedIds.has(ev.id))
        .map((ev: any) => ({
          id: String(ev.id),
          summary: ev.summary || "(No title)",
          start: ev.start?.dateTime || ev.start?.date || null,
          end: ev.end?.dateTime || ev.end?.date || null,
          isAllDay: Boolean(ev.start?.date && !ev.start?.dateTime),
          location: ev.location || null,
          meetingLink: ev.hangoutLink || null,
          busy: ev.transparency !== "transparent"
        }));
    } catch (calErr: any) {
      if (isGoogleAuthRevokedError(calErr)) {
        await setGoogleAuthStatus("Google authorization expired or was revoked. Reconnect your Google account.").catch(() => {});
      }
    }

    return res.status(200).json({ appointments: rows, failedEmails, calendarEvents });
  } catch (error: any) {
    return res.status(500).json({ error: error?.message || "Could not load appointments" });
  }
}
