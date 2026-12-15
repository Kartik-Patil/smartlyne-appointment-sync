import type { VercelRequest, VercelResponse } from "@vercel/node";
import crypto from "node:crypto";
import { createOAuthClient, GOOGLE_SCOPES } from "../../server/google/client.js";
import { isAuthenticated, setOAuthState } from "../../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!isAuthenticated(req)) return res.status(401).send("Authentication required");
  const state = crypto.randomBytes(24).toString("hex");
  setOAuthState(req, res, state);
  const url = createOAuthClient().generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: GOOGLE_SCOPES,
    state,
    include_granted_scopes: true
  });
  return res.redirect(url);
}
