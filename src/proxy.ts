import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

/**
 * Runs before every page and server action (not the webhook or health routes, see `config`).
 *  1. Refreshes the Supabase session cookies, so server components see a valid session.
 *  2. Sends signed-out requests for `/app` and `/ops` to the sign-in page.
 *
 * This is a first gate only. The role is checked again on the server by every page and action
 * (`requireRole()`), since the proxy can't see which role a page needs.
 */

const PROTECTED = ["/app", "/ops"];

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const isProtected = isProtectedPath(request.nextUrl.pathname);
  if (!url || !key) {
    // Fail closed: without Supabase there is no way to sign in.
    return isProtected ? signInRedirect(request) : NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        for (const [name, value] of Object.entries(headers ?? {})) response.headers.set(name, value);
      },
    },
  });

  // Don't put code between createServerClient and getUser: getUser is what refreshes the session.
  const { data } = await supabase.auth.getUser();
  if (!data.user && isProtected) {
    const redirect = signInRedirect(request);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }
  return response;
}

function signInRedirect(request: NextRequest): NextResponse {
  const target = request.nextUrl.clone();
  target.pathname = "/sign-in";
  target.search = "";
  return NextResponse.redirect(target);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/webhooks|api/health|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
