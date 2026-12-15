import type { VercelRequest, VercelResponse } from "@vercel/node";
import crypto from "node:crypto";
import { sql } from "../../server/db.js";
import {
  applySecurityHeaders,
  consumeRateLimit,
  getClientIp,
  setAdminSession
} from "../../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applySecurityHeaders(res);
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const ip = getClientIp(req);
  const limit = await consumeRateLimit(`login:${ip}`, 10, 15 * 60 * 1000, sql);
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(limit.retryAfterSeconds));
    return res.status(429).json({ error: "Too many login attempts. Please wait and try again." });
  }

  const password = String(req.body?.password || "");
  const expected = process.env.ADMIN_PASSWORD || "";
  if (!expected) return res.status(500).json({ error: "ADMIN_PASSWORD is not configured" });
  const a = Buffer.from(password);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Incorrect password" });
  }
  setAdminSession(res);
  return res.status(200).json({ ok: true });
}
