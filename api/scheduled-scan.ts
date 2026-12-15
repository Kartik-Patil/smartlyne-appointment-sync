import { handleSchedule } from "@vercel/schedules";
import { runAppointmentScan } from "../server/appointments/scanner.js";

export const POST = handleSchedule(async (metadata) => {
  console.log("SmartLyne scheduled scan", metadata.name, metadata.scheduledAt);
  const result = await runAppointmentScan("scheduled");
  console.log("SmartLyne scheduled scan result", result);
});
