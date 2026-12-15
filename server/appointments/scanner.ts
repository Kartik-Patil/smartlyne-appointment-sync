import crypto from "node:crypto";
import { sql as defaultSql } from "../db.js";
import {
  getGoogleClients as defaultGetGoogleClients,
  isGoogleAuthRevokedError,
  setGoogleAuthStatus
} from "../google/client.js";
import { parseAppointment, type ParsedAppointment } from "./parser.js";

export type ScanSource = "scheduled" | "manual";

export type ScannerDeps = {
  sql?: any;
  getGoogleClients?: () => Promise<{ gmail: any; calendar: any; accountEmail?: string }>;
  sourceSenderEmail?: string;
  notificationRecipient?: string;
  setAuthStatus?: (msg: string | null) => Promise<void>;
};

export type BusyInterval = { start?: string | null; end?: string | null };

export function hasBusyOverlap(
  busyIntervals: BusyInterval[],
  startsAt: Date,
  endsAt: Date
): BusyInterval | undefined {
  const reqStart = startsAt.getTime();
  const reqEnd = endsAt.getTime();
  return busyIntervals.find((slot) => {
    if (!slot.start || !slot.end) return false;
    const busyStart = new Date(slot.start).getTime();
    const busyEnd = new Date(slot.end).getTime();
    if (Number.isNaN(busyStart) || Number.isNaN(busyEnd)) return false;
    return busyStart < reqEnd && busyEnd > reqStart;
  });
}

export function deterministicEventId(messageId: string) {
  return `sl${crypto.createHash("sha256").update(messageId).digest("hex").slice(0, 48)}`;
}

export function notificationMarker(messageId: string) {
  return `SLAS-${crypto.createHash("sha256").update(messageId).digest("hex").slice(0, 12).toUpperCase()}`;
}

function decodeBody(data?: string | null) {
  if (!data) return "";
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function collectTextParts(part: any): string[] {
  const result: string[] = [];
  if (part?.mimeType === "text/plain" && part.body?.data) result.push(decodeBody(part.body.data));
  for (const child of part?.parts || []) result.push(...collectTextParts(child));
  return result;
}

function messageBody(payload: any): string {
  const plain = collectTextParts(payload).join("\n");
  if (plain.trim()) return plain;
  const html = collectHtmlParts(payload).join("\n");
  return html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

function collectHtmlParts(part: any): string[] {
  const result: string[] = [];
  if (part?.mimeType === "text/html" && part.body?.data) result.push(decodeBody(part.body.data));
  for (const child of part?.parts || []) result.push(...collectHtmlParts(child));
  return result;
}

function header(headers: any[] = [], name: string) {
  return headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || "";
}

async function acquireLock(sql: any) {
  const rows = await sql`
    INSERT INTO scan_locks (name, locked_until)
    VALUES ('gmail-appointment-scan', NOW() + INTERVAL '8 minutes')
    ON CONFLICT (name) DO UPDATE
      SET locked_until = NOW() + INTERVAL '8 minutes', updated_at = NOW()
      WHERE scan_locks.locked_until < NOW()
    RETURNING name
  `;
  return rows.length > 0;
}

async function releaseLock(sql: any) {
  await sql`UPDATE scan_locks SET locked_until = NOW(), updated_at = NOW() WHERE name = 'gmail-appointment-scan'`;
}

async function getEffectiveScanStart(sql: any): Promise<{ scanStartedAt: Date; queryAfter: Date }> {
  const rows = await sql`
    SELECT key, value FROM system_settings WHERE key IN ('scan_started_at', 'scan_watermark_at')
  `;
  const map = new Map<string, any>(rows.map((r: any) => [r.key, r.value]));
  const parseSetting = (val: any): Date | null => {
    const raw = typeof val === "string" ? val : val?.toString?.();
    if (!raw) return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const scanStartedAt = parseSetting(map.get("scan_started_at")) || new Date(Date.now() - 60 * 60 * 1000);
  const watermarkAt = parseSetting(map.get("scan_watermark_at"));
  if (!watermarkAt) {
    return { scanStartedAt, queryAfter: scanStartedAt };
  }
  // Keep a 10-minute overlap buffer before the watermark; Gmail message ID uniqueness prevents duplicates.
  const buffered = new Date(watermarkAt.getTime() - 10 * 60 * 1000);
  return {
    scanStartedAt,
    queryAfter: buffered.getTime() > scanStartedAt.getTime() ? buffered : scanStartedAt
  };
}

async function advanceWatermark(sql: any, scanStartedAt: Date, runStartedAt: Date) {
  const pendingRows = await sql`
    SELECT MIN(received_at) AS oldest_pending
    FROM processed_emails
    WHERE status IN ('failed', 'processing')
      AND received_at >= ${scanStartedAt}
  `;
  const oldestPending = pendingRows[0]?.oldest_pending ? new Date(pendingRows[0].oldest_pending) : null;
  let nextWatermark = runStartedAt;
  if (oldestPending && !Number.isNaN(oldestPending.getTime()) && oldestPending.getTime() < nextWatermark.getTime()) {
    nextWatermark = oldestPending;
  }
  if (nextWatermark.getTime() < scanStartedAt.getTime()) {
    nextWatermark = scanStartedAt;
  }
  await sql`
    INSERT INTO system_settings (key, value)
    VALUES ('scan_watermark_at', to_jsonb(${nextWatermark.toISOString()}::timestamptz))
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `;
}

async function getBusyIntervals(calendar: any, startsAt: Date, endsAt: Date): Promise<BusyInterval[]> {
  const result = await calendar.freebusy.query({
    requestBody: {
      timeMin: startsAt.toISOString(),
      timeMax: endsAt.toISOString(),
      timeZone: "Asia/Kolkata",
      items: [{ id: "primary" }]
    }
  });
  return result.data.calendars?.primary?.busy || [];
}

async function sendConflictEmail(
  sql: any,
  gmail: any,
  messageId: string,
  client: ParsedAppointment,
  conflictSummary: string,
  recipient: string
) {
  const marker = notificationMarker(messageId);
  const subject = `Appointment unavailable – ${client.clientName} (${marker})`;
  const existing = await sql`
    SELECT status FROM notification_logs WHERE gmail_message_id = ${messageId} LIMIT 1
  `;
  if (existing[0]?.status === "sent") return;

  await sql`
    INSERT INTO notification_logs (gmail_message_id, recipient, subject, status)
    VALUES (${messageId}, ${recipient}, ${subject}, 'pending')
    ON CONFLICT (gmail_message_id) DO UPDATE SET status = 'pending', last_error = NULL
  `;

  // Reconcile a previous send whose database acknowledgement may have failed.
  const sentSearch = await gmail.users.messages.list({
    userId: "me",
    q: `in:sent to:${recipient} "${marker}"`,
    maxResults: 1
  });
  if ((sentSearch.data.messages || []).length) {
    const sentId = sentSearch.data.messages![0].id || null;
    await sql`
      UPDATE notification_logs SET status='sent', gmail_sent_message_id=${sentId}, sent_at=NOW()
      WHERE gmail_message_id=${messageId}
    `;
    return;
  }

  const start = new Intl.DateTimeFormat("en-IN", { dateStyle: "full", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(client.startsAt);
  const body = [
    "Hello,",
    "",
    "The requested SmartLyne appointment cannot be scheduled because the time conflicts with an existing busy calendar event.",
    "",
    `Client: ${client.clientName}`,
    `Company: ${client.companyName || "Not provided"}`,
    `Requested date and time: ${start} (IST)`,
    `Conflicting calendar event: ${conflictSummary || "Existing busy calendar block"}`,
    "",
    "Please coordinate an alternate date and time with the client.",
    "",
    `Reference: ${marker}`,
    "",
    "This is an automated notification from SmartLyne Appointment Sync."
  ].join("\n");
  const raw = [
    `To: ${recipient}`,
    `Subject: ${subject}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    body
  ].join("\r\n");
  const encoded = Buffer.from(raw).toString("base64url");
  try {
    const sent = await gmail.users.messages.send({ userId: "me", requestBody: { raw: encoded } });
    await sql`
      UPDATE notification_logs
      SET status='sent', gmail_sent_message_id=${sent.data.id || null}, sent_at=NOW(), last_error=NULL
      WHERE gmail_message_id=${messageId}
    `;
  } catch (error: any) {
    await sql`
      UPDATE notification_logs SET status='failed', last_error=${String(error?.message || error)}
      WHERE gmail_message_id=${messageId}
    `;
    throw error;
  }
}

async function processMessage(
  sql: any,
  gmail: any,
  calendar: any,
  msgId: string,
  threadId: string | null,
  runId: number,
  sourceSender: string,
  notificationRecipient: string
) {
  const full = await gmail.users.messages.get({ userId: "me", id: msgId, format: "full" });
  const headers = full.data.payload?.headers || [];
  const from = header(headers, "From");
  const subject = header(headers, "Subject");
  const receivedAt = full.data.internalDate ? new Date(Number(full.data.internalDate)) : new Date();
  const body = messageBody(full.data.payload);
  const senderAddress = from.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]?.toLowerCase();
  const isAppointmentAssignment = /appointment\s+assigned|assigned\s+appointment/i.test(`${subject}\n${body}`);
  if (senderAddress !== sourceSender.toLowerCase() || !isAppointmentAssignment) {
    await sql`
      INSERT INTO processed_emails (gmail_message_id, gmail_thread_id, sender, subject, received_at, status)
      VALUES (${msgId}, ${threadId}, ${from}, ${subject}, ${receivedAt}, 'ignored')
      ON CONFLICT (gmail_message_id) DO NOTHING
    `;
    return "skipped" as const;
  }

  const claim = await sql`
    INSERT INTO processed_emails (gmail_message_id, gmail_thread_id, sender, subject, received_at, status)
    VALUES (${msgId}, ${threadId}, ${from}, ${subject}, ${receivedAt}, 'processing')
    ON CONFLICT (gmail_message_id) DO UPDATE
      SET status='processing', error_message=NULL, updated_at=NOW()
      WHERE processed_emails.status IN ('failed','processing')
        AND processed_emails.updated_at < NOW() - INTERVAL '10 minutes'
    RETURNING gmail_message_id
  `;
  if (!claim.length) return "skipped" as const;

  const appointment = parseAppointment(subject, body);
  if (!appointment) {
    await sql`
      UPDATE processed_emails SET status='failed', error_message='Could not parse appointment details', updated_at=NOW()
      WHERE gmail_message_id=${msgId}
    `;
    await sql`
      UPDATE sync_runs SET errors=errors+1 WHERE id=${runId}
    `;
    return "error" as const;
  }

  await sql`
    INSERT INTO appointments (
      gmail_message_id, client_name, company_name, client_email, client_phone,
      appointment_type, starts_at, ends_at, timezone, meeting_link, status
    ) VALUES (
      ${msgId}, ${appointment.clientName}, ${appointment.companyName}, ${appointment.clientEmail},
      ${appointment.clientPhone}, ${appointment.appointmentType}, ${appointment.startsAt},
      ${appointment.endsAt}, 'Asia/Kolkata', ${appointment.meetingLink}, 'pending'
    )
    ON CONFLICT (gmail_message_id) DO UPDATE SET updated_at=NOW()
  `;

  try {
    // Recover an event created by an earlier attempt whose database write did not complete.
    // Check this before FreeBusy so our own event is not mistaken for a conflict.
    const eventId = deterministicEventId(msgId);
    try {
      const existingEvent = await calendar.events.get({ calendarId: "primary", eventId });
      if (existingEvent.data.id) {
        await sql`
          UPDATE appointments SET status='scheduled', calendar_event_id=${existingEvent.data.id}, updated_at=NOW()
          WHERE gmail_message_id=${msgId}
        `;
        await sql`UPDATE processed_emails SET status='scheduled', updated_at=NOW() WHERE gmail_message_id=${msgId}`;
        await sql`UPDATE sync_runs SET appointments_created=appointments_created+1 WHERE id=${runId}`;
        return "scheduled" as const;
      }
    } catch (lookupError: any) {
      if (Number(lookupError?.code) !== 404) throw lookupError;
    }

    // Note: Google Calendar FreeBusy followed by events.insert is not an atomic reservation.
    // Deterministic event IDs prevent duplicate self-inserts, and 409 responses are reconciled below.
    const busy = await getBusyIntervals(calendar, appointment.startsAt, appointment.endsAt);
    const conflict = hasBusyOverlap(busy, appointment.startsAt, appointment.endsAt);

    if (conflict) {
      const conflictStart = new Date(conflict.start!);
      const conflictEnd = new Date(conflict.end!);
      const events = await calendar.events.list({
        calendarId: "primary",
        timeMin: conflictStart.toISOString(),
        timeMax: conflictEnd.toISOString(),
        singleEvents: true,
        maxResults: 20
      });
      const conflictSummary = (events.data.items || []).find(
        (e: any) => e.status !== "cancelled" && e.transparency !== "transparent"
      )?.summary || "Busy calendar block";
      await sql`
        UPDATE appointments SET status='conflict', conflict_event_summary=${conflictSummary}, updated_at=NOW()
        WHERE gmail_message_id=${msgId}
      `;
      await sendConflictEmail(sql, gmail, msgId, appointment, conflictSummary, notificationRecipient);
      await sql`UPDATE processed_emails SET status='conflict', updated_at=NOW() WHERE gmail_message_id=${msgId}`;
      await sql`UPDATE sync_runs SET conflicts_found=conflicts_found+1 WHERE id=${runId}`;
      return "conflict" as const;
    }

    let createdEventId = eventId;
    try {
      const event = await calendar.events.insert({
        calendarId: "primary",
        requestBody: {
          id: eventId,
          summary: `${appointment.appointmentType} – ${appointment.clientName}${appointment.companyName ? ` (${appointment.companyName})` : ""}`,
          description: [
            `Client: ${appointment.clientName}`,
            `Company: ${appointment.companyName || "Not provided"}`,
            `Email: ${appointment.clientEmail || "Not provided"}`,
            `Phone: ${appointment.clientPhone || "Not provided"}`,
            `Type: ${appointment.appointmentType}`,
            `Meeting link: ${appointment.meetingLink || "Not provided"}`,
            `Source Gmail Message ID: ${msgId}`
          ].join("\n"),
          start: { dateTime: appointment.startsAt.toISOString(), timeZone: "Asia/Kolkata" },
          end: { dateTime: appointment.endsAt.toISOString(), timeZone: "Asia/Kolkata" },
          location: appointment.meetingLink || undefined,
          transparency: "opaque"
        },
        sendUpdates: "none"
      });
      createdEventId = event.data.id || eventId;
    } catch (error: any) {
      if (Number(error?.code) !== 409) throw error;
      const existing = await calendar.events.get({ calendarId: "primary", eventId });
      createdEventId = existing.data.id || eventId;
    }

    await sql`
      UPDATE appointments SET status='scheduled', calendar_event_id=${createdEventId}, updated_at=NOW()
      WHERE gmail_message_id=${msgId}
    `;
    await sql`UPDATE processed_emails SET status='scheduled', updated_at=NOW() WHERE gmail_message_id=${msgId}`;
    await sql`UPDATE sync_runs SET appointments_created=appointments_created+1 WHERE id=${runId}`;
    return "scheduled" as const;
  } catch (error: any) {
    await sql`
      UPDATE appointments SET status='failed', updated_at=NOW() WHERE gmail_message_id=${msgId}
    `;
    await sql`
      UPDATE processed_emails SET status='failed', error_message=${String(error?.message || error)}, updated_at=NOW()
      WHERE gmail_message_id=${msgId}
    `;
    await sql`UPDATE sync_runs SET errors=errors+1 WHERE id=${runId}`;
    return "error" as const;
  }
}

export async function runAppointmentScan(source: ScanSource, deps: ScannerDeps = {}) {
  const sql = deps.sql || defaultSql;
  const getGoogleClients = deps.getGoogleClients || defaultGetGoogleClients;
  const sourceSender = deps.sourceSenderEmail || process.env.GOOGLE_ACCOUNT_EMAIL || "kusetech@gmail.com";
  const notificationRecipient = deps.notificationRecipient || process.env.COMPANY_NOTIFICATION_EMAIL || "kusetech@gmail.com";
  const setAuthStatus = deps.setAuthStatus || setGoogleAuthStatus;

  const lockAcquired = await acquireLock(sql);
  if (!lockAcquired) return { status: "skipped", reason: "Another scan is already running" };

  let runId: number | null = null;
  const runStartedAt = new Date();
  try {
    const runRows = await sql`
      INSERT INTO sync_runs (trigger_source, status) VALUES (${source}, 'running') RETURNING id
    `;
    runId = Number(runRows[0].id);

    const { gmail, calendar } = await getGoogleClients();
    const { scanStartedAt, queryAfter } = await getEffectiveScanStart(sql);
    const after = Math.floor(queryAfter.getTime() / 1000);
    const maxResults = Math.min(Math.max(Number(process.env.GMAIL_SCAN_LIMIT || 25), 1), 100);
    const messages: Array<{ id?: string | null; threadId?: string | null }> = [];
    let pageToken: string | undefined;
    // Search broadly enough to catch both "Appointment Assigned" and "Assigned Appointment".
    // The message parser filters out unrelated emails from the same sender.
    for (let page = 0; page < 10; page++) {
      const listing = await gmail.users.messages.list({
        userId: "me",
        q: `from:${sourceSender} after:${after}`,
        maxResults: Math.min(maxResults, 100),
        pageToken
      });
      messages.push(...(listing.data.messages || []));
      pageToken = listing.data.nextPageToken || undefined;
      if (!pageToken) break;
    }
    await sql`UPDATE sync_runs SET messages_found=${messages.length} WHERE id=${runId}`;

    let scheduled = 0, conflicts = 0, skipped = 0, errors = 0;
    for (const message of messages) {
      if (!message.id) continue;
      const result = await processMessage(
        sql,
        gmail,
        calendar,
        message.id,
        message.threadId || null,
        runId,
        sourceSender,
        notificationRecipient
      );
      if (result === "scheduled") scheduled++;
      else if (result === "conflict") conflicts++;
      else if (result === "skipped") skipped++;
      else errors++;
    }

    if (errors === 0) {
      await setAuthStatus(null).catch(() => {});
      await advanceWatermark(sql, scanStartedAt, runStartedAt);
    }

    const status = errors > 0 ? (scheduled + conflicts > 0 ? "partial" : "failed") : "completed";
    await sql`
      UPDATE sync_runs SET status=${status}, messages_skipped=${skipped}, finished_at=NOW(),
      details=${sql.json({ scanned: messages.length, scheduled, conflicts, skipped, errors })}
      WHERE id=${runId}
    `;
    await sql`
      INSERT INTO system_settings (key, value) VALUES ('last_scan_at', to_jsonb(NOW()))
      ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=NOW()
    `;
    return { status, scanned: messages.length, scheduled, conflicts, skipped, errors, runId };
  } catch (error: any) {
    if (isGoogleAuthRevokedError(error)) {
      await setAuthStatus("Google authorization expired or was revoked. Reconnect your Google account.").catch(() => {});
    }
    if (runId) {
      await sql`
        UPDATE sync_runs SET status='failed', errors=errors+1, finished_at=NOW(),
        details=${sql.json({ error: String(error?.message || error) })}
        WHERE id=${runId}
      `;
    }
    throw error;
  } finally {
    await releaseLock(sql);
  }
}
