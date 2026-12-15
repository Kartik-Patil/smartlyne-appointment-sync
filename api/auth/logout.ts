import type { VercelRequest, VercelResponse } from "@vercel/node";
import { applySecurityHeaders, clearCookie, requireCsrf } from "../../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applySecurityHeaders(res);
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!requireCsrf(req, res)) return;
  clearCookie(res, "slas_session");
  return res.status(200).json({ ok: true });
}
