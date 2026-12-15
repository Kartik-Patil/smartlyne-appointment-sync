import crypto from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";

const COOKIE_NAME = "slas_session";
const OAUTH_COOKIE = "slas_oauth_state";
const memoryRateLimits = new Map<string, { count: number; expiresAt: number }>();

export function applySecurityHeaders(res: VercelResponse) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Cache-Control", "no-store");
}

export function getClientIp(req: VercelRequest): string {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (raw) return raw.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

export function verifyCsrfOrigin(req: VercelRequest): boolean {
  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer;
  const candidate = originHeader || (refererHeader ? (() => {
    try {
      return new URL(refererHeader).origin;
    } catch {
      return "invalid";
    }
  })() : "");

  if (!candidate) {
    const secFetchSite = req.headers["sec-fetch-site"];
    return !secFetchSite || secFetchSite === "same-origin" || secFetchSite === "same-site" || secFetchSite === "none";
  }
  if (candidate === "invalid") return false;

  const allowedOrigins = new Set<string>();
  if (process.env.APP_URL) {
    try {
      allowedOrigins.add(new URL(process.env.APP_URL).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const hostValue = Array.isArray(host) ? host[0] : host;
  if (hostValue) {
    allowedOrigins.add(`https://${hostValue}`);
    allowedOrigins.add(`http://${hostValue}`);
  }
  return allowedOrigins.has(candidate);
}

export function requireCsrf(req: VercelRequest, res: VercelResponse): boolean {
  if (verifyCsrfOrigin(req)) return true;
  res.status(403).json({ error: "Cross-site request blocked" });
  return false;
}

export async function consumeRateLimit(
  key: string,
  maxAttempts: number,
  windowMs: number,
  sqlClient?: any
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const now = Date.now();
  if (sqlClient) {
    try {
      const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));
      const rows = await sqlClient`
        INSERT INTO rate_limits (key, count, window_expires_at)
        VALUES (${key}, 1, NOW() + (${windowSeconds} * INTERVAL '1 second'))
        ON CONFLICT (key) DO UPDATE SET
          count = CASE
            WHEN rate_limits.window_expires_at < NOW() THEN 1
            ELSE rate_limits.count + 1
          END,
          window_expires_at = CASE
            WHEN rate_limits.window_expires_at < NOW() THEN NOW() + (${windowSeconds} * INTERVAL '1 second')
            ELSE rate_limits.window_expires_at
          END
        RETURNING count, EXTRACT(EPOCH FROM (window_expires_at - NOW()))::int AS remaining_seconds
      `;
      const row = rows[0];
      if (row) {
        return {
          allowed: Number(row.count) <= maxAttempts,
          retryAfterSeconds: Math.max(1, Number(row.remaining_seconds || windowSeconds))
        };
      }
    } catch {
      // Fall back to in-memory limiter if rate_limits table is unavailable.
    }
  }

  const existing = memoryRateLimits.get(key);
  if (!existing || existing.expiresAt <= now) {
    memoryRateLimits.set(key, { count: 1, expiresAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: Math.ceil(windowMs / 1000) };
  }
  existing.count += 1;
  return {
    allowed: existing.count <= maxAttempts,
    retryAfterSeconds: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000))
  };
}

export function resetMemoryRateLimits() {
  memoryRateLimits.clear();
}

export function setCookie(res: VercelResponse, name: string, value: string, maxAge: number) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}

export function clearCookie(res: VercelResponse, name: string) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

function parseCookies(req: VercelRequest): Record<string, string> {
  const raw = req.headers.cookie || "";
  return Object.fromEntries(raw.split(";").map((part) => {
    const index = part.indexOf("=");
    if (index < 0) return ["", ""];
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function sign(value: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not configured");
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

export function createSession() {
  const expires = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ exp: expires, role: "admin" })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function isAuthenticated(req: VercelRequest): boolean {
  try {
    const token = parseCookies(req)[COOKIE_NAME];
    if (!token) return false;
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return false;
    const expected = sign(payload);
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return decoded.role === "admin" && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

export function requireAdmin(req: VercelRequest, res: VercelResponse): boolean {
  if (isAuthenticated(req)) return true;
  res.status(401).json({ error: "Authentication required" });
  return false;
}

export function setAdminSession(res: VercelResponse) {
  setCookie(res, COOKIE_NAME, createSession(), 7 * 24 * 60 * 60);
}

export function setOAuthState(req: VercelRequest, res: VercelResponse, state: string) {
  setCookie(res, OAUTH_COOKIE, state, 10 * 60);
}

export function getOAuthState(req: VercelRequest): string | undefined {
  return parseCookies(req)[OAUTH_COOKIE];
}

export function clearOAuthState(res: VercelResponse) {
  clearCookie(res, OAUTH_COOKIE);
}

export function encryptSecret(plainText: string): string {
  const keyHex = process.env.TOKEN_ENCRYPTION_KEY;
  if (!keyHex || !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be 64 hexadecimal characters");
  }
  const key = Buffer.from(keyHex, "hex");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((part) => part.toString("base64url")).join(".");
}

export function decryptSecret(value: string): string {
  const keyHex = process.env.TOKEN_ENCRYPTION_KEY;
  if (!keyHex || !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be 64 hexadecimal characters");
  }
  const [ivText, tagText, encryptedText] = value.split(".");
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedText, "base64url")),
    decipher.final()
  ]).toString("utf8");
}
