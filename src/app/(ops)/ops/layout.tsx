import { SignedInAs } from "@/components/auth/sign-out-button";
import { requireRole } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function OpsLayout({ children }: { children: React.ReactNode }) {
  const session = await requireRole("ops");
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="border-b">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-6 py-3">
          <div className="grid">
            <span className="text-sm font-semibold">Corgi Banking · Ops</span>
            <span className="text-xs text-muted-foreground">{session.displayName}</span>
          </div>
          <SignedInAs session={session} />
        </div>
      </header>
      <main className="mx-auto grid w-full max-w-6xl gap-6 px-6 py-8">{children}</main>
    </div>
  );
}
