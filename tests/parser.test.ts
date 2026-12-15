import { describe, expect, it } from "vitest";
import { parseAppointment } from "../server/appointments/parser";

describe("parseAppointment", () => {
  it("parses a follow-up without a meeting link and applies 45 minutes", () => {
    const result = parseAppointment(
      "Assigned Appointment: M K Patil (V.K Industries) (17 Dec 2026, 12:00 PM)",
      "Client: M K Patil (V.K Industries)\nDate & Time: 17 Dec 2026, 12:00 PM\nEmail: mkpatil2@gmail.com\nPhone: 9844052232"
    );
    expect(result?.appointmentType).toBe("Follow-up");
    expect(result?.clientName).toBe("M K Patil");
    expect(result?.companyName).toBe("V.K Industries");
    expect(result?.startsAt.toISOString()).toBe("2026-12-17T06:30:00.000Z");
    expect(result?.endsAt.toISOString()).toBe("2026-12-17T07:15:00.000Z");
  });

  it("classifies an appointment with a meeting URL as a demo", () => {
    const result = parseAppointment(
      "Assigned Appointment: Demo Client (17 Dec 2026, 12:00 PM)",
      "Client: Demo Client\nDate & Time: 17 Dec 2026, 12:00 PM\nhttps://meet.google.com/abc-defg-hij"
    );
    expect(result?.appointmentType).toBe("Demo");
    expect(result?.meetingLink).toContain("meet.google.com");
  });

  it("returns null when date/time cannot be parsed", () => {
    expect(parseAppointment("Appointment Assigned", "Client: No Date")).toBeNull();
  });
});
