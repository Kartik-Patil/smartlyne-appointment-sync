import crypto from "node:crypto";
import { handleSchedule } from "@vercel/schedules";
import { runAppointmentScan } from "../server/appointments/scanner.js";

const EXPECTED_SCHEDULE_NAME = "smartlyne-hourly-mail-scan";

function verifyCronSecret(request: Request): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected) return true;
  const authHeader = request.headers.get("authorization") || "";
  const expectedHeader = `Bearer ${expected}`;
  const a = Buffer.from(authHeader);
  const b = Buffer.from(expectedHeader);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const POST = handleSchedule(async (metadata, request) => {
  if (!verifyCronSecret(request)) {
    throw new Error("Unauthorized schedule invocation");
  }
  if (metadata.name !== EXPECTED_SCHEDULE_NAME) {
    throw new Error(`Unexpected schedule name: ${metadata.name}`);
  }
  console.log("SmartLyne scheduled scan", metadata.name, metadata.scheduledAt);
  const result = await runAppointmentScan("scheduled");
  console.log("SmartLyne scheduled scan result", result);
});
