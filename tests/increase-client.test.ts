import { describe, expect, it } from "vitest";
import { INCREASE_SANDBOX_BASE_URL, createIncreaseClient } from "@/lib/increase/client";

const apiKey = "fake_key_for_tests";

describe("createIncreaseClient", () => {
  it("accepts the sandbox base URL", () => {
    const client = createIncreaseClient({ apiKey, baseURL: INCREASE_SANDBOX_BASE_URL });
    expect(client.baseURL).toBe("https://sandbox.increase.com");
  });

  it.each([
    "https://api.increase.com",
    "https://sandbox.increase.com/",
    "http://sandbox.increase.com",
    "https://sandbox.increase.com.evil.example",
    "",
  ])("refuses %j", (baseURL) => {
    expect(() => createIncreaseClient({ apiKey, baseURL })).toThrow(/must be exactly https:\/\/sandbox\.increase\.com/);
  });
});
