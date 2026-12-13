import { describe, expect, it } from "vitest";
import { APP_DB_OPTIONS } from "@/lib/db/client";

// The app connects through the Supabase transaction pooler. Pipelined queries hang there until the
// statement timeout (seen in production on /app), and prepared statements aren't supported.
describe("app database options", () => {
  it("sends one query per connection at a time, without prepared statements", () => {
    expect(APP_DB_OPTIONS.max_pipeline).toBe(1);
    expect(APP_DB_OPTIONS.prepare).toBe(false);
    expect(APP_DB_OPTIONS.max).toBeLessThanOrEqual(3);
  });
});
