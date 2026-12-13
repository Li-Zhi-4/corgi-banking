/**
 * Creates the demo sign-ins: one owner and two ops users (maker-checker needs two).
 *
 *   pnpm seed --db=supabase   profiles in Supabase (DIRECT_URL)            — production
 *   pnpm seed --db=local      profiles in the local Docker DB (corgi_test) — `pnpm dev:local`
 *
 * Users are created in Supabase Auth with the admin API (`SUPABASE_SECRET_KEY`), email pre-confirmed.
 * Both targets share the same Supabase Auth users; each database gets its own `profiles` rows
 * (id = auth.users.id), which is where the role lives.
 *
 * Passwords are generated once and kept in `.env.seed.local` (git-ignored by `.env*`). Re-running
 * reuses them and resets each user's password to match the file. Nothing secret is printed.
 */
import { config } from "dotenv";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "../src/lib/db/client";
import { profiles } from "../src/lib/db/schema";

config({ path: ".env.local", quiet: true });

const PASSWORDS_FILE = ".env.seed.local";

const USERS = [
  { key: "OWNER", email: "owner@example.com", displayName: "Corgi Demo owner", role: "owner" },
  { key: "OPS_A", email: "ops@example.com", displayName: "Ops reviewer A", role: "ops" },
  { key: "OPS_B", email: "ops2@example.com", displayName: "Ops reviewer B", role: "ops" },
] as const;

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing or invalid environment variables: ${name}`);
  return value;
}

function loadPasswords(): Record<string, string> {
  const passwords: Record<string, string> = {};
  if (fs.existsSync(PASSWORDS_FILE)) {
    for (const line of fs.readFileSync(PASSWORDS_FILE, "utf8").split("\n")) {
      const match = /^SEED_([A-Z_]+)_PASSWORD=(.+)$/.exec(line.trim());
      if (match) passwords[match[1]] = match[2];
    }
  }
  let changed = false;
  for (const user of USERS) {
    if (!passwords[user.key]) {
      passwords[user.key] = randomBytes(18).toString("base64url");
      changed = true;
    }
  }
  if (changed || !fs.existsSync(PASSWORDS_FILE)) {
    const lines = [
      "# Demo sign-ins created by `pnpm seed`. Local only: never commit or paste these.",
      ...USERS.flatMap((u) => [`SEED_${u.key}_EMAIL=${u.email}`, `SEED_${u.key}_PASSWORD=${passwords[u.key]}`]),
      "",
    ];
    fs.writeFileSync(PASSWORDS_FILE, lines.join("\n"), { mode: 0o600 });
  }
  return passwords;
}

async function main() {
  const target = process.argv.find((a) => a.startsWith("--db="))?.slice("--db=".length);
  if (target !== "supabase" && target !== "local") throw new Error("Pass --db=supabase or --db=local");
  const dbUrl = target === "supabase" ? need("DIRECT_URL") : need("TEST_DATABASE_URL");

  const passwords = loadPasswords();
  const supabase = createClient(need("NEXT_PUBLIC_SUPABASE_URL"), need("SUPABASE_SECRET_KEY"), {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const existing = new Map<string, string>();
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Supabase listUsers failed: ${error.status ?? ""} ${error.code ?? error.name}`);
    for (const u of data.users) if (u.email) existing.set(u.email.toLowerCase(), u.id);
    if (data.users.length < 200) break;
  }

  const handle = createTestDb(dbUrl, { max: 1 });
  try {
    for (const user of USERS) {
      let id = existing.get(user.email);
      if (id) {
        const { error } = await supabase.auth.admin.updateUserById(id, { password: passwords[user.key], email_confirm: true });
        if (error) throw new Error(`Supabase updateUser failed for ${user.email}: ${error.code ?? error.name}`);
      } else {
        const { data, error } = await supabase.auth.admin.createUser({
          email: user.email,
          password: passwords[user.key],
          email_confirm: true,
        });
        if (error || !data.user) throw new Error(`Supabase createUser failed for ${user.email}: ${error?.code ?? error?.name}`);
        id = data.user.id;
      }

      // An older profile with this email but another ID (local only: the pre-B4 stand-in owner) keeps
      // its row, since audit rows reference it, but gives up the email.
      const [clash] = await handle.db.select({ id: profiles.id }).from(profiles).where(eq(profiles.email, user.email));
      if (clash && clash.id !== id) {
        if (target !== "local") throw new Error(`profiles already has ${user.email} under another ID; fix it by hand`);
        await handle.db
          .update(profiles)
          .set({ email: sql`'retired+' || ${clash.id}::text || '@localhost.invalid'` })
          .where(eq(profiles.id, clash.id));
      }
      await handle.db
        .insert(profiles)
        .values({ id, email: user.email, displayName: user.displayName, role: user.role })
        .onConflictDoUpdate({ target: profiles.id, set: { email: user.email, displayName: user.displayName, role: user.role } });
      console.log(`  ${user.email.padEnd(20)} ${user.role.padEnd(5)} ${existing.has(user.email) ? "updated" : "created"}`);
    }
  } finally {
    await handle.sql.end();
  }
  console.log(`Seeded ${USERS.length} users into ${target}. Passwords are in ${PASSWORDS_FILE} (git-ignored).`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Seed failed");
  process.exit(1);
});
