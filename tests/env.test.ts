import { describe, expect, it } from "vitest";
import { parseServerEnv } from "@/lib/env";

const valid = {
  INCREASE_API_KEY: "fake_increase_key_value",
  INCREASE_BASE_URL: "https://sandbox.increase.com",
  PLAID_CLIENT_ID: "fake_plaid_client",
  PLAID_SECRET: "fake_plaid_secret_value",
  PLAID_ENV: "sandbox",
  DATABASE_URL: "postgresql://user:fake_db_password@localhost:6543/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fake",
  SUPABASE_SECRET_KEY: "sb_secret_fake_value",
};

describe("parseServerEnv", () => {
  it("accepts a complete env and leaves the webhook secret optional", () => {
    const env = parseServerEnv(valid);
    expect(env.INCREASE_WEBHOOK_SECRET).toBeUndefined();
    expect(env.DEMO_MODE).toBe(false);
  });

  it("parses DEMO_MODE as a boolean", () => {
    expect(parseServerEnv({ ...valid, DEMO_MODE: "true" }).DEMO_MODE).toBe(true);
  });

  it("lists missing names, sorted, and treats empty strings as missing", () => {
    const incomplete: Record<string, string | undefined> = { ...valid, INCREASE_API_KEY: "" };
    delete incomplete.PLAID_SECRET;
    delete incomplete.DATABASE_URL;
    expect(() => parseServerEnv(incomplete)).toThrow(
      "Missing or invalid environment variables: DATABASE_URL, INCREASE_API_KEY, PLAID_SECRET",
    );
  });

  it("rejects a non-sandbox Plaid env", () => {
    expect(() => parseServerEnv({ ...valid, PLAID_ENV: "production" })).toThrow(/PLAID_ENV/);
  });

  it("never includes values in the error message", () => {
    const leaky = { ...valid, PLAID_ENV: "production", INCREASE_BASE_URL: "not a url" };
    let message = "";
    try {
      parseServerEnv(leaky);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("INCREASE_BASE_URL");
    for (const value of Object.values(leaky)) {
      expect(message).not.toContain(value);
    }
  });
});
