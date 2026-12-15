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
    const match = text.match(new RegExp(`(?:^|\\\\n)\\\\s*${label}\\\\s*[:：-]\\\\s*(.+)`, "i"));
    if (match?.[1]) return match[1].trim().split(/\r?\n/)[0].trim();
  }
  return null;
}

function parseIndiaDate(dateText: string, timeText: string): Date | null {
  const match = dateText.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  const time = timeText.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!match || !time) return null;
  const day = Number(match[1]);
  const month = MONTHS[match[2].toLowerCase()];
  const year = Number(match[3]);
  let hour = Number(time[1]);
  const minute = Number(time[2]);
  if (month === undefined || hour < 1 || hour > 12 || minute > 59) return null;
  const meridiem = time[3].toUpperCase();
  if (meridiem === "PM" && hour !== 12) hour += 12;
  if (meridiem === "AM" && hour === 12) hour = 0;
  // India is UTC+05:30. Construct UTC directly to avoid server timezone dependence.
  return new Date(Date.UTC(year, month, day, hour - 5, minute - 30));
}

function cleanName(value: string): { name: string; company: string | null } {
  const match = value.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
  return match ? { name: match[1].trim(), company: match[2].trim() } : { name: value.trim(), company: null };
}

export function parseAppointment(subject: string, body: string): ParsedAppointment | null {
  const combined = `${body}\n${subject}`;
  const rawClient = extractValue(body, ["Client(?: Name)?", "Customer(?: Name)?", "Name"])
    || subject.replace(/^Assigned Appointment:\s*/i, "").replace(/\s*\(\d{1,2}\s+[A-Za-z]+\s+\d{4}.*$/i, "").trim();

  const dateTimeLine = extractValue(body, ["Date\\s*&\\s*Time", "Appointment Date(?:\\s*&\\s*Time)?", "Date and Time"]);
  let dateText = "";
  let timeText = "";
  if (dateTimeLine) {
    const match = dateTimeLine.match(/(\d{1,2}\s+[A-Za-z]+\s+\d{4})[,\s]+(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
    if (match) {
      dateText = match[1];
      timeText = match[2];
    }
  }
  if (!dateText || !timeText) {
    const subjectDate = subject.match(/(\d{1,2}\s+[A-Za-z]+\s+\d{4})[,\s]+(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
    if (subjectDate) {
      dateText = subjectDate[1];
      timeText = subjectDate[2];
    }
  }
  if (!rawClient || !dateText || !timeText) return null;

  const startsAt = parseIndiaDate(dateText, timeText);
  if (!startsAt || Number.isNaN(startsAt.getTime())) return null;
  const { name, company } = cleanName(rawClient);
  if (!name) return null;

  const email = extractValue(body, ["Email", "Client Email"]);
  const phone = extractValue(body, ["Phone", "Mobile", "Contact Number"]);
  const explicitMeetingLink = extractValue(body, ["Meeting Link", "Meeting URL", "Join Link", "Video Link"]);
  const link = explicitMeetingLink?.match(/https?:\/\/[^\s<>"\')]+/i)?.[0]
    || combined.match(/https?:\/\/(?:meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com)[^\s<>"\')]+/i)?.[0]
    || null;
  const endsAt = new Date(startsAt.getTime() + 45 * 60 * 1000);

  return {
    clientName: name,
    companyName: company,
    clientEmail: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
    clientPhone: phone ? phone.replace(/[^\d+]/g, "") : null,
    startsAt,
    endsAt,
    appointmentType: link ? "Demo" : "Follow-up",
    meetingLink: link
  };
}
