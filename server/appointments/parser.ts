export type ParsedAppointment = {
  clientName: string;
  companyName: string | null;
  clientEmail: string | null;
  clientPhone: string | null;
  startsAt: Date;
  endsAt: Date;
  appointmentType: "Demo" | "Follow-up";
  meetingLink: string | null;
};

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2,
  apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6,
  aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9,
  october: 9, nov: 10, november: 10, dec: 11, december: 11
};

function extractValue(text: string, labels: string[]): string | null {
  for (const label of labels) {
    const match = text.match(new RegExp(`(?:^|\\r?\\n)\\s*${label}\\s*[:：-]\\s*(.+)`, "i"));
    if (match?.[1]) return match[1].trim().split(/\r?\n/)[0].trim();
  }
  return null;
}

function buildIndiaDate(year: number, monthIndex: number, day: number, hour24: number, minute: number): Date | null {
  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return null;
  if (hour24 < 0 || hour24 > 23 || minute < 0 || minute > 59) return null;
  // Validate that the calendar date does not overflow (e.g., 31 Feb).
  const check = new Date(Date.UTC(year, monthIndex, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== monthIndex ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  // India is UTC+05:30. Construct UTC directly to avoid server timezone dependence.
  return new Date(Date.UTC(year, monthIndex, day, hour24 - 5, minute - 30));
}

function parseTime(timeText: string): { hour24: number; minute: number } | null {
  const match12 = timeText.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (match12) {
    let hour = Number(match12[1]);
    const minute = Number(match12[2]);
    if (hour < 1 || hour > 12 || minute > 59) return null;
    const meridiem = match12[3].toUpperCase();
    if (meridiem === "PM" && hour !== 12) hour += 12;
    if (meridiem === "AM" && hour === 12) hour = 0;
    return { hour24: hour, minute };
  }
  const match24 = timeText.match(/^(\d{1,2}):(\d{2})$/);
  if (match24) {
    const hour24 = Number(match24[1]);
    const minute = Number(match24[2]);
    if (hour24 < 0 || hour24 > 23 || minute > 59) return null;
    return { hour24, minute };
  }
  return null;
}

function parseIndiaDate(dateText: string, timeText: string): Date | null {
  const parsedTime = parseTime(timeText.trim());
  if (!parsedTime) return null;

  const namedMonth = dateText.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (namedMonth) {
    const day = Number(namedMonth[1]);
    const month = MONTHS[namedMonth[2].toLowerCase()];
    const year = Number(namedMonth[3]);
    if (month === undefined) return null;
    return buildIndiaDate(year, month, day, parsedTime.hour24, parsedTime.minute);
  }

  const isoDate = dateText.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoDate) {
    return buildIndiaDate(
      Number(isoDate[1]),
      Number(isoDate[2]) - 1,
      Number(isoDate[3]),
      parsedTime.hour24,
      parsedTime.minute
    );
  }

  const dmySlash = dateText.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmySlash) {
    return buildIndiaDate(
      Number(dmySlash[3]),
      Number(dmySlash[2]) - 1,
      Number(dmySlash[1]),
      parsedTime.hour24,
      parsedTime.minute
    );
  }

  return null;
}

function cleanName(value: string): { name: string; company: string | null } {
  const match = value.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
  return match ? { name: match[1].trim(), company: match[2].trim() } : { name: value.trim(), company: null };
}

function extractDateTimePair(text: string): { dateText: string; timeText: string } | null {
  const patterns = [
    /(\d{1,2}\s+[A-Za-z]+\s+\d{4})[,\s]+(\d{1,2}:\d{2}\s*(?:AM|PM))/i,
    /(\d{4}-\d{1,2}-\d{1,2})[,\sT]+(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i,
    /(\d{1,2}[/-]\d{1,2}[/-]\d{4})[,\s]+(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i,
    /(\d{1,2}\s+[A-Za-z]+\s+\d{4})[,\s]+(\d{1,2}:\d{2})\b/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1] && match?.[2]) {
      return { dateText: match[1].trim(), timeText: match[2].trim() };
    }
  }
  return null;
}

export function parseAppointment(subject: string, body: string): ParsedAppointment | null {
  const combined = `${body}\n${subject}`;
  const explicitClient = extractValue(body, ["Client(?:\\s+Name)?", "Customer(?:\\s+Name)?", "Name"]);
  const subjectClientMatch = subject.match(/^Assigned\s+Appointment\s*[:\-]\s*(.+?)(?:\s*\(\d{1,2}\s+[A-Za-z]+\s+\d{4}.*)?$/i);
  const rawClient = explicitClient || (subjectClientMatch?.[1]?.trim() || "");

  const dateTimeLine = extractValue(body, ["Date\\s*&\\s*Time", "Appointment\\s+Date(?:\\s*&\\s*Time)?", "Date\\s+and\\s+Time", "Scheduled\\s+For"]);
  const separateDate = extractValue(body, ["Date", "Appointment\\s+Date"]);
  const separateTime = extractValue(body, ["Time", "Appointment\\s+Time"]);

  let pair = dateTimeLine ? extractDateTimePair(dateTimeLine) : null;
  if (!pair && separateDate && separateTime) {
    pair = { dateText: separateDate, timeText: separateTime };
  }
  if (!pair) {
    pair = extractDateTimePair(subject);
  }
  if (!rawClient || !pair) return null;

  const startsAt = parseIndiaDate(pair.dateText, pair.timeText);
  if (!startsAt || Number.isNaN(startsAt.getTime())) return null;
  const { name, company } = cleanName(rawClient);
  if (!name) return null;

  const email = extractValue(body, ["Email", "Client\\s+Email"]);
  const phone = extractValue(body, ["Phone", "Mobile", "Contact\\s+Number"]);
  const explicitMeetingLink = extractValue(body, ["Meeting\\s+Link", "Meeting\\s+URL", "Join\\s+Link", "Video\\s+Link"]);
  const link = explicitMeetingLink?.match(/https?:\/\/[^\s<>"')]+/i)?.[0]
    || combined.match(/https?:\/\/(?:meet\.google\.com|(?:[a-z0-9-]+\.)*zoom\.us|teams\.microsoft\.com|teams\.live\.com)[^\s<>"')]+/i)?.[0]
    || null;
  const endsAt = new Date(startsAt.getTime() + 45 * 60 * 1000);

  return {
    clientName: name,
    companyName: company,
    clientEmail: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
    clientPhone: phone ? phone.replace(/[^\d+]/g, "") || null : null,
    startsAt,
    endsAt,
    appointmentType: link ? "Demo" : "Follow-up",
    meetingLink: link
  };
}
