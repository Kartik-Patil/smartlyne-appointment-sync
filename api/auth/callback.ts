import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sql } from "../../server/db.js";
import { createOAuthClient } from "../../server/google/client.js";
import { clearOAuthState, encryptSecret, getOAuthState } from "../../server/security.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const state = String(req.query.state || "");
  const savedState = getOAuthState(req);
  clearOAuthState(res);
  if (!state || !savedState || state !== savedState) return res.status(400).send("Invalid OAuth state. Start the connection again.");
  if (req.query.error) return res.status(400).send(`Google authorization failed: ${String(req.query.error)}`);

  try {
    const code = String(req.query.code || "");
    const oauth = createOAuthClient();
    const { tokens } = await oauth.getToken(code);
    if (!tokens.refresh_token) {
      return res.status(400).send("Google did not return a refresh token. Revoke this app in Google Account permissions and reconnect with consent.");
    }
    oauth.setCredentials(tokens);
    const oauth2 = (await import("googleapis")).google.oauth2({ version: "v2", auth: oauth });
    const profile = await oauth2.userinfo.get();
    const email = (profile.data.email || "").toLowerCase();
    const expectedEmail = (process.env.GOOGLE_ACCOUNT_EMAIL || "kusetech@gmail.com").toLowerCase();
    if (email !== expectedEmail) {
      return res.status(400).send(`Connected Google account must be ${expectedEmail}. You connected ${email || "an account with no email address"}.`);
    }
    const encrypted = encryptSecret(tokens.refresh_token);
    await sql`
      INSERT INTO google_accounts (email, refresh_token_encrypted, access_token, token_expiry)
      VALUES (${email}, ${encrypted}, ${tokens.access_token || null},
        ${tokens.expiry_date ? new Date(tokens.expiry_date) : null})
      ON CONFLICT (email) DO UPDATE SET
        refresh_token_encrypted=EXCLUDED.refresh_token_encrypted,
        access_token=EXCLUDED.access_token,
        token_expiry=EXCLUDED.token_expiry,
        updated_at=NOW()
    `;
    await sql`
      INSERT INTO system_settings (key, value) VALUES ('scan_started_at', to_jsonb(NOW()))
      ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=NOW()
    `;
    await sql`
      INSERT INTO system_settings (key, value) VALUES ('google_auth_error', 'null'::jsonb)
      ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=NOW()
    `;
    return res.redirect(`${process.env.APP_URL || ""}/?connected=1`);
  } catch (error: any) {
    console.error("Google OAuth callback failed", error);
    return res.status(500).send("Google connection failed. Check server logs and OAuth configuration.");
  }
}
