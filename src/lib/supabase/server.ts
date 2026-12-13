import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/**
 * Supabase client for server components, server actions and route handlers. It is used for
 * Supabase Auth only; data goes through Drizzle. Reads the session from the request's cookies.
 *
 * Server components can't set cookies, so `setAll` is allowed to fail there: `src/proxy.ts`
 * refreshes the session cookies on every request before the page renders.
 */
export async function createSupabaseServerClient() {
  const cookieStore = await cookies();
  return createServerClient(supabaseUrl(), supabasePublishableKey(), {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Called from a server component; the proxy keeps the session fresh.
        }
      },
    },
  });
}

export function supabaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) throw new Error("Missing or invalid environment variables: NEXT_PUBLIC_SUPABASE_URL");
  return url;
}

export function supabasePublishableKey(): string {
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!key) throw new Error("Missing or invalid environment variables: NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  return key;
}
