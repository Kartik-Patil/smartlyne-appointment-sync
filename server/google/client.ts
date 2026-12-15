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
