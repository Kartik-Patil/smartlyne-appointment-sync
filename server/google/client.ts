import { google } from "googleapis";
import { sql } from "../db.js";
import { decryptSecret } from "../security.js";

export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/calendar"
];

export function createOAuthClient() {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI } = process.env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REDIRECT_URI) {
    throw new Error("Google OAuth environment variables are incomplete");
  }
  return new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI);
}

export function isGoogleAuthRevokedError(error: any): boolean {
  const message = String(error?.message || error?.response?.data?.error || "").toLowerCase();
  const code = Number(error?.code || error?.status || error?.response?.status || 0);
  const errorType = String(error?.response?.data?.error || "").toLowerCase();
  return (
    errorType === "invalid_grant" ||
    message.includes("invalid_grant") ||
    message.includes("token has been expired or revoked") ||
    message.includes("invalid credentials") ||
    code === 401
  );
}

export async function setGoogleAuthStatus(errorMessage: string | null) {
  await sql`
    INSERT INTO system_settings (key, value)
    VALUES ('google_auth_error', ${sql.json(errorMessage)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `;
}

export async function getGoogleAuthStatus(): Promise<string | null> {
  const rows = await sql`SELECT value FROM system_settings WHERE key = 'google_auth_error' LIMIT 1`;
  const val = rows[0]?.value;
  return typeof val === "string" && val.trim() ? val : null;
}

export async function getGoogleClients() {
  const accountEmail = process.env.GOOGLE_ACCOUNT_EMAIL || "kusetech@gmail.com";
  const rows = await sql`
    SELECT refresh_token_encrypted
    FROM google_accounts
    WHERE email = ${accountEmail}
    LIMIT 1
  `;
  if (!rows.length) throw new Error("Google account is not connected yet");

  const oauth = createOAuthClient();
  oauth.setCredentials({ refresh_token: decryptSecret(rows[0].refresh_token_encrypted) });
  const gmail = google.gmail({ version: "v1", auth: oauth });
  const calendar = google.calendar({ version: "v3", auth: oauth });
  return { oauth, gmail, calendar, accountEmail };
}
