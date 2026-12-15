import type { VercelRequest, VercelResponse } from "@vercel/node";
import { isAuthenticated } from "../../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  return res.status(200).json({ authenticated: isAuthenticated(req) });
}
