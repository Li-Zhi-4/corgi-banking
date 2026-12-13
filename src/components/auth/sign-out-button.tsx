import { signOutAction } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import type { Session } from "@/lib/auth/session";

/** Who is signed in, with their role, and a sign-out button. */
export function SignedInAs({ session }: { session: Session }) {
  return (
    <form action={signOutAction} className="flex items-center gap-2">
      <span className="text-xs text-muted-foreground">
        {session.email} · {session.role}
      </span>
      <Button type="submit" variant="ghost" size="sm">
        Sign out
      </Button>
    </form>
  );
}
