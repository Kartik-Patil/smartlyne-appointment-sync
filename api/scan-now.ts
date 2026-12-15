import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sql } from "../server/db.js";
import {
  applySecurityHeaders,
  consumeRateLimit,
  getClientIp,
  requireAdmin,
  requireCsrf
} from "../server/security.js";
import { runAppointmentScan } from "../server/appointments/scanner.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applySecurityHeaders(res);
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!requireAdmin(req, res)) return;
  if (!requireCsrf(req, res)) return;

  const ip = getClientIp(req);
  const limit = await consumeRateLimit(`scan-now:${ip}`, 10, 5 * 60 * 1000, sql);
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(limit.retryAfterSeconds));
    return res.status(429).json({ error: "Too many manual scan requests. Please wait a few minutes." });
  }

  try {
    const result = await runAppointmentScan("manual");
    return res.status(200).json(result);
  } catch (error: any) {
    console.error("Manual scan failed", error);
    return res.status(500).json({ error: error?.message || "Scan failed" });
  }
}
