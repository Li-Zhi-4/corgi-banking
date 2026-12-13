import { redirect } from "next/navigation";
import { HOME_BY_ROLE, SIGN_IN_PATH, resolveSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function Home() {
  const session = await resolveSession();
  redirect(session ? HOME_BY_ROLE[session.role] : SIGN_IN_PATH);
}
