import { describe, expect, it } from "vitest";
import { parseAppointment } from "../server/appointments/parser";

describe("parseAppointment", () => {
  it("extracts multi-line body fields including email, phone, and date/time without relying on subject", () => {
    const result = parseAppointment(
      "Appointment Assigned",
      [
        "Hello Team,",
        "Client: M K Patil (V.K Industries)",
        "Date & Time: 17 Dec 2026, 02:30 PM",
        "Email: mkpatil2@gmail.com",
        "Phone: +91 98440-52232"
      ].join("\n")
    );
    expect(result).not.toBeNull();
    expect(result?.appointmentType).toBe("Follow-up");
    expect(result?.clientName).toBe("M K Patil");
    expect(result?.companyName).toBe("V.K Industries");
    expect(result?.clientEmail).toBe("mkpatil2@gmail.com");
    expect(result?.clientPhone).toBe("+919844052232");
    // 14:30 IST -> 09:00 UTC, +45m -> 09:45 UTC
    expect(result?.startsAt.toISOString()).toBe("2026-12-17T09:00:00.000Z");
    expect(result?.endsAt.toISOString()).toBe("2026-12-17T09:45:00.000Z");
  });

  it("correctly converts 12:00 PM and 12:00 AM IST to UTC", () => {
    const noon = parseAppointment(
      "Assigned Appointment: Noon Client (17 Dec 2026, 12:00 PM)",
      "Client: Noon Client\nDate & Time: 17 Dec 2026, 12:00 PM"
    );
    expect(noon?.startsAt.toISOString()).toBe("2026-12-17T06:30:00.000Z");
    expect(noon?.endsAt.toISOString()).toBe("2026-12-17T07:15:00.000Z");

    const midnight = parseAppointment(
      "Assigned Appointment: Midnight Client (17 Dec 2026, 12:00 AM)",
      "Client: Midnight Client\nDate & Time: 17 Dec 2026, 12:00 AM"
    );
    // 00:00 IST on 17 Dec is 18:30 UTC on 16 Dec
    expect(midnight?.startsAt.toISOString()).toBe("2026-12-16T18:30:00.000Z");
    expect(midnight?.endsAt.toISOString()).toBe("2026-12-16T19:15:00.000Z");
  });

  it("classifies an appointment with a recognized conferencing URL or explicit Meeting Link as Demo", () => {
    const googleMeet = parseAppointment(
      "Assigned Appointment: Demo Client (17 Dec 2026, 12:00 PM)",
      "Client: Demo Client\nDate & Time: 17 Dec 2026, 12:00 PM\nhttps://meet.google.com/abc-defg-hij"
    );
    expect(googleMeet?.appointmentType).toBe("Demo");
    expect(googleMeet?.meetingLink).toBe("https://meet.google.com/abc-defg-hij");

    const zoomSubdomain = parseAppointment(
      "Appointment Assigned",
      "Client: Zoom Client\nDate & Time: 17/12/2026 15:00\nJoin: https://us02web.zoom.us/j/123456789"
    );
    expect(zoomSubdomain?.appointmentType).toBe("Demo");
    expect(zoomSubdomain?.meetingLink).toBe("https://us02web.zoom.us/j/123456789");
    expect(zoomSubdomain?.startsAt.toISOString()).toBe("2026-12-17T09:30:00.000Z");

    const explicitLabel = parseAppointment(
      "Appointment Assigned",
      "Client: Custom Link Client\nDate: 2026-12-17\nTime: 10:00 AM\nMeeting Link: https://video.smartlyne.com/room/42"
    );
    expect(explicitLabel?.appointmentType).toBe("Demo");
    expect(explicitLabel?.meetingLink).toBe("https://video.smartlyne.com/room/42");
  });

  it("ignores non-meeting URLs when not explicitly labelled as a meeting link", () => {
    const result = parseAppointment(
      "Appointment Assigned",
      "Client: Website Client\nDate & Time: 17 Dec 2026, 11:00 AM\nCompany site: https://example.com"
    );
    expect(result?.appointmentType).toBe("Follow-up");
    expect(result?.meetingLink).toBeNull();
  });

  it("rejects missing client name, missing date/time, and invalid calendar dates", () => {
    expect(parseAppointment("Appointment Assigned", "Client: No Date")).toBeNull();
    expect(parseAppointment("Appointment Assigned", "Date & Time: 17 Dec 2026, 10:00 AM")).toBeNull();
    expect(parseAppointment("Appointment Assigned", "Client: Bad Date\nDate & Time: 31 Feb 2026, 10:00 AM")).toBeNull();
    expect(parseAppointment("Appointment Assigned", "Client: Bad Time\nDate & Time: 17 Dec 2026, 13:00 PM")).toBeNull();
  });
});
