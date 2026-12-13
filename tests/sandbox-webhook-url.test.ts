import { describe, expect, it } from "vitest";
import { ownWebhookUrl } from "@/lib/sandbox/webhook-url";

describe("ownWebhookUrl", () => {
  it("prefers APP_BASE_URL", () => {
    expect(ownWebhookUrl({ APP_BASE_URL: "https://corgi.example.com" }, "evil.example.com")).toBe(
      "https://corgi.example.com/api/webhooks/increase",
    );
  });

  it("uses Vercel's production domain in production", () => {
    expect(ownWebhookUrl({ VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "corgi.vercel.app" }, "evil.example.com")).toBe(
      "https://corgi.vercel.app/api/webhooks/increase",
    );
  });

  it("trusts the Host header only for this machine", () => {
    expect(ownWebhookUrl({}, "localhost:3000")).toBe("http://localhost:3000/api/webhooks/increase");
    expect(ownWebhookUrl({}, "127.0.0.1:3000")).toBe("http://127.0.0.1:3000/api/webhooks/increase");
    for (const host of ["evil.example.com", "localhost.evil.com", "localhost:3000@evil.com", "", null]) {
      expect(() => ownWebhookUrl({}, host)).toThrow(/APP_BASE_URL/);
    }
  });

  it("doesn't use a preview deployment's Host header", () => {
    expect(() => ownWebhookUrl({ VERCEL_ENV: "preview" }, "corgi-git-x.vercel.app")).toThrow(/APP_BASE_URL/);
  });
});
