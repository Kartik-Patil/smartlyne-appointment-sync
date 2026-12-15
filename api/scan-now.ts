import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireAdmin } from "../server/security.js";
import { runAppointmentScan } from "../server/appointments/scanner.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!requireAdmin(req, res)) return;
  try {
    const result = await runAppointmentScan("manual");
    return res.status(200).json(result);
  } catch (error: any) {
    console.error("Manual scan failed", error);
    return res.status(500).json({ error: error?.message || "Scan failed" });
  }
}
