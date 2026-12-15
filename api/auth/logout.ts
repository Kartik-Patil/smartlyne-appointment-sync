import type { VercelRequest, VercelResponse } from "@vercel/node";
import { clearCookie } from "../../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  clearCookie(res, "slas_session");
  return res.status(200).json({ ok: true });
}
