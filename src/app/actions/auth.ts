"use server";

import { redirect } from "next/navigation";
import { HOME_BY_ROLE, SIGN_IN_PATH, isRole, loadProfile } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type SignInState = { error: string } | null;

const WRONG = "Email or password is incorrect.";

/** Email and password sign-in through Supabase Auth, then to the home page for the user's role. */
export async function signInAction(_prev: SignInState, form: FormData): Promise<SignInState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  if (!email || !password) return { error: "Enter your email and password." };

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) return { error: WRONG };

  const profile = await loadProfile(getDb(), data.user.id);
  if (!profile || !isRole(profile.role)) {
    await supabase.auth.signOut();
    return { error: "This user has no role in Corgi Banking. Ask an admin to run the seed script." };
  }
  redirect(HOME_BY_ROLE[profile.role]);
}

export async function signOutAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect(SIGN_IN_PATH);
}
