import { describe, expect, it } from "vitest";
import {
  deterministicEventId,
  hasBusyOverlap,
  notificationMarker,
  runAppointmentScan
} from "../server/appointments/scanner";

type MockDbState = {
  lockUntil: number;
  scanStartedAt: Date;
  watermarkAt: Date | null;
  processedEmails: Map<string, any>;
  appointments: Map<string, any>;
  notifications: Map<string, any>;
  syncRuns: any[];
  authError: string | null;
};

function createMockSql(state: MockDbState, options?: { failOnAppointmentStatusUpdate?: boolean; failOnNotificationSentUpdate?: boolean }) {
  const sqlFn: any = async (strings: TemplateStringsArray, ...values: any[]) => {
    const query = strings.join(" ").replace(/\s+/g, " ").trim();

    if (query.startsWith("INSERT INTO scan_locks")) {
      if (state.lockUntil > Date.now()) return [];
      state.lockUntil = Date.now() + 8 * 60 * 1000;
      return [{ name: "gmail-appointment-scan" }];
    }
    if (query.startsWith("UPDATE scan_locks SET locked_until")) {
      state.lockUntil = 0;
      return [];
    }
    if (query.startsWith("INSERT INTO sync_runs")) {
      const id = state.syncRuns.length + 1;
      state.syncRuns.push({ id, trigger_source: values[0], status: "running", messages_found: 0, appointments_created: 0, conflicts_found: 0, errors: 0 });
      return [{ id }];
    }
    if (query.startsWith("SELECT key, value FROM system_settings")) {
      const rows: any[] = [{ key: "scan_started_at", value: state.scanStartedAt.toISOString() }];
      if (state.watermarkAt) rows.push({ key: "scan_watermark_at", value: state.watermarkAt.toISOString() });
      return rows;
    }
    if (query.startsWith("SELECT MIN(received_at) AS oldest_pending")) {
      const pending = [...state.processedEmails.values()].filter((e) => e.status === "failed" || e.status === "processing");
      return [{ oldest_pending: pending.length ? pending[0].received_at : null }];
    }
    if (query.includes("INSERT INTO system_settings") && query.includes("scan_watermark_at")) {
      state.watermarkAt = new Date(values[0]);
      return [];
    }
    if (query.includes("INSERT INTO system_settings") && query.includes("last_scan_at")) {
      return [];
    }
    if (query.startsWith("UPDATE sync_runs SET messages_found")) {
      const run = state.syncRuns.find((r) => r.id === values[1]);
      if (run) run.messages_found = values[0];
      return [];
    }
    if (query.startsWith("UPDATE sync_runs SET appointments_created")) {
      const run = state.syncRuns.find((r) => r.id === values[0]);
      if (run) run.appointments_created += 1;
      return [];
    }
    if (query.startsWith("UPDATE sync_runs SET conflicts_found")) {
      const run = state.syncRuns.find((r) => r.id === values[0]);
      if (run) run.conflicts_found += 1;
      return [];
    }
    if (query.startsWith("UPDATE sync_runs SET errors=errors+1 WHERE id=")) {
      const run = state.syncRuns.find((r) => r.id === values[0]);
      if (run) run.errors += 1;
      return [];
    }
    if (query.startsWith("UPDATE sync_runs SET status='failed'")) {
      const run = state.syncRuns.find((r) => r.id === values[1]);
      if (run) {
        run.status = "failed";
        run.errors += 1;
        run.details = values[0];
      }
      return [];
    }
    if (query.startsWith("UPDATE sync_runs SET status=")) {
      const run = state.syncRuns.find((r) => r.id === values[3]);
      if (run) {
        run.status = values[0];
        run.messages_skipped = values[1];
        run.details = values[2];
      }
      return [];
    }
    if (query.includes("VALUES (") && query.includes("'ignored')")) {
      const [id, threadId, sender, subject, receivedAt] = values;
      if (!state.processedEmails.has(id)) {
        state.processedEmails.set(id, { gmail_message_id: id, gmail_thread_id: threadId, sender, subject, received_at: receivedAt, status: "ignored" });
      }
      return [];
    }
    if (query.includes("VALUES (") && query.includes("'processing')")) {
      const [id, threadId, sender, subject, receivedAt] = values;
      const existing = state.processedEmails.get(id);
      if (!existing) {
        state.processedEmails.set(id, { gmail_message_id: id, gmail_thread_id: threadId, sender, subject, received_at: receivedAt, status: "processing", updated_at: Date.now() });
        return [{ gmail_message_id: id }];
      }
      if ((existing.status === "failed" || existing.status === "processing") && existing.updated_at < Date.now() - 10 * 60 * 1000) {
        existing.status = "processing";
        existing.updated_at = Date.now();
        return [{ gmail_message_id: id }];
      }
      return [];
    }
    if (query.startsWith("UPDATE processed_emails SET status='failed'")) {
      const msgId = values.length === 1 ? values[0] : values[1];
      const errMsg = values.length === 1 ? "Could not parse appointment details" : values[0];
      const email = state.processedEmails.get(msgId);
      if (email) {
        email.status = "failed";
        email.error_message = errMsg;
        email.updated_at = Date.now() - 15 * 60 * 1000; // allow immediate retry in tests
      }
      return [];
    }
    if (query.startsWith("UPDATE processed_emails SET status='scheduled'")) {
      const email = state.processedEmails.get(values[0]);
      if (email) email.status = "scheduled";
      return [];
    }
    if (query.startsWith("UPDATE processed_emails SET status='conflict'")) {
      const email = state.processedEmails.get(values[0]);
      if (email) email.status = "conflict";
      return [];
    }
    if (query.startsWith("INSERT INTO appointments")) {
      const [id, client_name, company_name, client_email, client_phone, appointment_type, starts_at, ends_at, meeting_link] = values;
      if (!state.appointments.has(id)) {
        state.appointments.set(id, { gmail_message_id: id, client_name, company_name, client_email, client_phone, appointment_type, starts_at, ends_at, meeting_link, status: "pending", calendar_event_id: null });
      }
      return [];
    }
    if (query.startsWith("UPDATE appointments SET status='scheduled'")) {
      if (options?.failOnAppointmentStatusUpdate) {
        options.failOnAppointmentStatusUpdate = false;
        throw new Error("Simulated DB write failure after event insert");
      }
      const appt = state.appointments.get(values[1]);
      if (appt) {
        appt.status = "scheduled";
        appt.calendar_event_id = values[0];
      }
      return [];
    }
    if (query.startsWith("UPDATE appointments SET status='conflict'")) {
      const appt = state.appointments.get(values[1]);
      if (appt) {
        appt.status = "conflict";
        appt.conflict_event_summary = values[0];
      }
      return [];
    }
    if (query.startsWith("UPDATE appointments SET status='failed'")) {
      const appt = state.appointments.get(values[0]);
      if (appt) appt.status = "failed";
      return [];
    }
    if (query.startsWith("SELECT status FROM notification_logs")) {
      const row = state.notifications.get(values[0]);
      return row ? [{ status: row.status }] : [];
    }
    if (query.startsWith("INSERT INTO notification_logs")) {
      const [id, recipient, subject] = values;
      state.notifications.set(id, { gmail_message_id: id, recipient, subject, status: "pending", gmail_sent_message_id: null });
      return [];
    }
    if (query.startsWith("UPDATE notification_logs SET status='sent'")) {
      if (options?.failOnNotificationSentUpdate) {
        options.failOnNotificationSentUpdate = false;
        throw new Error("Simulated DB write failure after email send");
      }
      const row = state.notifications.get(values[1]);
      if (row) {
        row.status = "sent";
        row.gmail_sent_message_id = values[0];
      }
      return [];
    }
    if (query.startsWith("UPDATE notification_logs SET status='failed'")) {
      const row = state.notifications.get(values[1]);
      if (row) row.status = "failed";
      return [];
    }
    return [];
  };
  sqlFn.json = (v: any) => v;
  return sqlFn;
}

function encodeEmail(from: string, subject: string, body: string, internalDate = Date.now()) {
  return {
    data: {
      internalDate: String(internalDate),
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "From", value: from },
          { name: "Subject", value: subject }
        ],
        body: { data: Buffer.from(body, "utf8").toString("base64url") }
      }
    }
  };
}

describe("hasBusyOverlap", () => {
  const start = new Date("2026-12-17T06:30:00.000Z"); // 12:00 PM IST
  const end = new Date("2026-12-17T07:15:00.000Z"); // 12:45 PM IST

  it("treats exact touching boundaries as free and 1-minute overlap as conflict", () => {
    expect(hasBusyOverlap([{ start: "2026-12-17T05:45:00.000Z", end: "2026-12-17T06:30:00.000Z" }], start, end)).toBeUndefined();
    expect(hasBusyOverlap([{ start: "2026-12-17T07:15:00.000Z", end: "2026-12-17T08:00:00.000Z" }], start, end)).toBeUndefined();
    expect(hasBusyOverlap([{ start: "2026-12-17T06:29:00.000Z", end: "2026-12-17T06:31:00.000Z" }], start, end)).toBeDefined();
  });

  it("detects all-day busy blocks as conflicts", () => {
    const allDay = [{ start: "2026-12-16T18:30:00.000Z", end: "2026-12-17T18:30:00.000Z" }];
    expect(hasBusyOverlap(allDay, start, end)).toBeDefined();
  });
});

describe("scanner acceptance scenarios (AT-001 to AT-015)", () => {
  function baseState(): MockDbState {
    return {
      lockUntil: 0,
      scanStartedAt: new Date("2026-12-15T00:00:00.000Z"),
      watermarkAt: null,
      processedEmails: new Map(),
      appointments: new Map(),
      notifications: new Map(),
      syncRuns: [],
      authError: null
    };
  }

  it("AT-001 & AT-002 & AT-005 & AT-008 & AT-009: creates Demo/Follow-up, ignores other senders, flags bad dates, and avoids duplicates", async () => {
    const state = baseState();
    const sql = createMockSql(state);
    const insertedEvents: any[] = [];
    const messages = new Map<string, any>([
      ["msg-demo", encodeEmail("kusetech@gmail.com", "Appointment Assigned", "Client: Alice (Acme)\nDate & Time: 17 Dec 2026, 12:00 PM\nhttps://meet.google.com/aaa-bbbb-ccc")],
      ["msg-followup", encodeEmail("kusetech@gmail.com", "Appointment Assigned", "Client: Bob\nDate & Time: 17 Dec 2026, 03:00 PM")],
      ["msg-other", encodeEmail("random@example.com", "Appointment Assigned", "Client: Eve\nDate & Time: 17 Dec 2026, 04:00 PM")],
      ["msg-baddate", encodeEmail("kusetech@gmail.com", "Appointment Assigned", "Client: NoDate")]
    ]);

    const gmail = {
      users: {
        messages: {
          list: async ({ pageToken }: any) => {
            if (!pageToken) return { data: { messages: [{ id: "msg-demo" }, { id: "msg-followup" }], nextPageToken: "p2" } };
            return { data: { messages: [{ id: "msg-other" }, { id: "msg-baddate" }] } };
          },
          get: async ({ id }: any) => messages.get(id),
          send: async () => ({ data: { id: "sent-1" } })
        }
      }
    };
    const calendar = {
      freebusy: { query: async () => ({ data: { calendars: { primary: { busy: [] } } } }) },
      events: {
        get: async () => { throw { code: 404 }; },
        list: async () => ({ data: { items: [] } }),
        insert: async ({ requestBody }: any) => {
          insertedEvents.push(requestBody);
          return { data: { id: requestBody.id } };
        }
      }
    };

    const first = await runAppointmentScan("manual", {
      sql,
      getGoogleClients: async () => ({ gmail, calendar }),
      setAuthStatus: async (m) => { state.authError = m; }
    });
    expect(first.status).toBe("partial");
    expect(first.scheduled).toBe(2);
    expect(first.skipped).toBe(1);
    expect(first.errors).toBe(1);
    expect(insertedEvents).toHaveLength(2);
    expect(insertedEvents[0].summary).toContain("Demo – Alice (Acme)");
    expect(insertedEvents[1].summary).toContain("Follow-up – Bob");
    expect(state.processedEmails.get("msg-other")?.status).toBe("ignored");
    expect(state.processedEmails.get("msg-baddate")?.status).toBe("failed");

    // AT-005: repeat scan does not duplicate scheduled appointments
    messages.set("msg-baddate", encodeEmail("kusetech@gmail.com", "Appointment Assigned", "Client: Fixed\nDate & Time: 18 Dec 2026, 10:00 AM"));
    const second = await runAppointmentScan("scheduled", {
      sql,
      getGoogleClients: async () => ({ gmail, calendar }),
      setAuthStatus: async (m) => { state.authError = m; }
    });
    expect(second.scheduled).toBe(1); // only the previously failed one after fix
    expect(insertedEvents).toHaveLength(3);
  });

  it("AT-003 & AT-004 & AT-007: handles conflict (including all-day) without creating event and reconciles Sent mail", async () => {
    const state = baseState();
    const sql = createMockSql(state, { failOnNotificationSentUpdate: true });
    let sendCalls = 0;
    let insertCalls = 0;
    const sentMessages: any[] = [];
    const msgId = "msg-conflict";
    const marker = notificationMarker(msgId);

    const gmail = {
      users: {
        messages: {
          list: async ({ q }: any) => {
            if (String(q).includes("in:sent")) {
              return { data: { messages: sentMessages.filter((m) => m.raw.includes(marker)) } };
            }
            return { data: { messages: [{ id: msgId }] } };
          },
          get: async () => encodeEmail("kusetech@gmail.com", "Appointment Assigned", "Client: Conflict Client\nDate & Time: 17 Dec 2026, 12:00 PM"),
          send: async ({ requestBody }: any) => {
            sendCalls += 1;
            const decoded = Buffer.from(requestBody.raw, "base64url").toString("utf8");
            sentMessages.push({ id: `sent-${sendCalls}`, raw: decoded });
            return { data: { id: `sent-${sendCalls}` } };
          }
        }
      }
    };
    const calendar = {
      freebusy: {
        query: async () => ({
          data: { calendars: { primary: { busy: [{ start: "2026-12-16T18:30:00.000Z", end: "2026-12-17T18:30:00.000Z" }] } } }
        })
      },
      events: {
        get: async () => { throw { code: 404 }; },
        list: async () => ({ data: { items: [{ status: "confirmed", transparency: "opaque", summary: "Company Offsite (All Day)" }] } }),
        insert: async () => { insertCalls += 1; return { data: { id: "never" } }; }
      }
    };

    // First run sends conflict email, then DB ack fails
    const first = await runAppointmentScan("manual", {
      sql,
      getGoogleClients: async () => ({ gmail, calendar }),
      setAuthStatus: async () => {}
    });
    expect(first.errors).toBe(1);
    expect(insertCalls).toBe(0);
    expect(sendCalls).toBe(1);

    // AT-007: Retry finds marker in Sent mail and does NOT resend
    const second = await runAppointmentScan("scheduled", {
      sql,
      getGoogleClients: async () => ({ gmail, calendar }),
      setAuthStatus: async () => {}
    });
    expect(second.conflicts).toBe(1);
    expect(sendCalls).toBe(1);
    expect(state.notifications.get(msgId)?.status).toBe("sent");
    expect(state.notifications.get(msgId)?.recipient).toBe("kusetech@gmail.com");
  });

  it("AT-006: reconciles deterministic event ID when event was created before DB ack failed", async () => {
    const state = baseState();
    const sql = createMockSql(state, { failOnAppointmentStatusUpdate: true });
    const msgId = "msg-reconcile";
    const expectedId = deterministicEventId(msgId);
    const createdEvents = new Map<string, any>();

    const gmail = {
      users: {
        messages: {
          list: async () => ({ data: { messages: [{ id: msgId }] } }),
          get: async () => encodeEmail("kusetech@gmail.com", "Appointment Assigned", "Client: Reconcile Client\nDate & Time: 17 Dec 2026, 02:00 PM")
        }
      }
    };
    const calendar = {
      freebusy: { query: async () => ({ data: { calendars: { primary: { busy: [] } } } }) },
      events: {
        get: async ({ eventId }: any) => {
          const ev = createdEvents.get(eventId);
          if (!ev) throw { code: 404 };
          return { data: ev };
        },
        insert: async ({ requestBody }: any) => {
          createdEvents.set(requestBody.id, requestBody);
          return { data: { id: requestBody.id } };
        }
      }
    };

    const first = await runAppointmentScan("manual", { sql, getGoogleClients: async () => ({ gmail, calendar }), setAuthStatus: async () => {} });
    expect(first.errors).toBe(1);
    expect(createdEvents.size).toBe(1);

    const second = await runAppointmentScan("scheduled", { sql, getGoogleClients: async () => ({ gmail, calendar }), setAuthStatus: async () => {} });
    expect(second.scheduled).toBe(1);
    expect(createdEvents.size).toBe(1);
    expect(state.appointments.get(msgId)?.calendar_event_id).toBe(expectedId);
  });

  it("AT-012 & AT-013: skips concurrent scan when locked and records failure when Google API is unavailable", async () => {
    const state = baseState();
    state.lockUntil = Date.now() + 60_000;
    const sql = createMockSql(state);

    const skipped = await runAppointmentScan("manual", {
      sql,
      getGoogleClients: async () => ({ gmail: {}, calendar: {} }),
      setAuthStatus: async () => {}
    });
    expect(skipped.status).toBe("skipped");

    state.lockUntil = 0;
    await expect(
      runAppointmentScan("scheduled", {
        sql,
        getGoogleClients: async () => { throw { code: 401, message: "invalid_grant" }; },
        setAuthStatus: async (msg) => { state.authError = msg; }
      })
    ).rejects.toBeTruthy();
    expect(state.authError).toContain("Reconnect");
    expect(state.syncRuns[0].status).toBe("failed");
  });
});
