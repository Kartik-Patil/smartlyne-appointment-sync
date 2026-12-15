import { beforeEach, describe, expect, it } from "vitest";
import {
  consumeRateLimit,
  createSession,
  decryptSecret,
  encryptSecret,
  isAuthenticated,
  resetMemoryRateLimits,
  verifyCsrfOrigin
} from "../server/security";
import oauthCallback from "../api/auth/callback";

describe("security helpers", () => {
  beforeEach(() => {
    process.env.SESSION_SECRET = "test-session-secret-32-chars-minimum";
    process.env.TOKEN_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.APP_URL = "https://sync.smartlyne.example";
    resetMemoryRateLimits();
  });

  it("creates and validates signed session cookies", () => {
    const token = createSession();
    expect(isAuthenticated({ headers: { cookie: `slas_session=${encodeURIComponent(token)}` } } as any)).toBe(true);
    expect(isAuthenticated({ headers: { cookie: `slas_session=${encodeURIComponent(token)}tampered` } } as any)).toBe(false);
    expect(isAuthenticated({ headers: {} } as any)).toBe(false);
  });

  it("encrypts and decrypts refresh tokens using AES-256-GCM", () => {
    const encrypted = encryptSecret("1//refresh-token-value");
    expect(encrypted).not.toContain("refresh-token-value");
    expect(decryptSecret(encrypted)).toBe("1//refresh-token-value");
  });

  it("enforces rate limits per key", async () => {
    for (let i = 0; i < 3; i++) {
      const res = await consumeRateLimit("login:1.2.3.4", 3, 60_000);
      expect(res.allowed).toBe(true);
    }
    const blocked = await consumeRateLimit("login:1.2.3.4", 3, 60_000);
    expect(blocked.allowed).toBe(false);
  });

  it("validates CSRF origin against APP_URL and Host", () => {
    expect(verifyCsrfOrigin({ headers: { origin: "https://sync.smartlyne.example", host: "sync.smartlyne.example" } } as any)).toBe(true);
    expect(verifyCsrfOrigin({ headers: { origin: "https://evil.example", host: "sync.smartlyne.example" } } as any)).toBe(false);
  });

  it("AT-010: rejects Google OAuth callback with invalid state", async () => {
    const statusCalls: number[] = [];
    const sentBodies: string[] = [];
    const res: any = {
      setHeader() {},
      status(code: number) {
        statusCalls.push(code);
        return this;
      },
      send(body: string) {
        sentBodies.push(body);
        return this;
      }
    };
    const req: any = {
      query: { state: "wrong-state", code: "abc" },
      headers: { cookie: "slas_oauth_state=expected-state" }
    };
    await oauthCallback(req, res);
    expect(statusCalls[0]).toBe(400);
    expect(sentBodies[0]).toContain("Invalid OAuth state");
  });
});
