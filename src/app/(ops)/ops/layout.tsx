import { SignedInAs } from "@/components/auth/sign-out-button";
import { OpsNav } from "@/components/ops/nav";
import { SandboxDrawer } from "@/components/sandbox/sandbox-drawer";
import { loadOps } from "@/lib/ops/load";
import { getDrawerOptions } from "@/lib/sandbox/options";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function OpsLayout({ children }: LayoutProps<"/ops">) {
  const { session, db, account } = await loadOps();
  const options = account ? await getDrawerOptions(db, account.id) : null;

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="border-b">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="grid">
            <span className="text-sm font-semibold">Corgi Banking · Ops</span>
            <span className="text-xs text-muted-foreground">{session.displayName}</span>
          </div>
          <div className="flex items-center gap-2">
            <SignedInAs session={session} />
            <SandboxDrawer
              role="ops"
              account={account ? { name: account.name, cardLast4: account.card?.last4 ?? null } : null}
              options={options}
            />
          </div>
        </div>
        <div className="mx-auto w-full max-w-6xl px-6 pb-2">
          <OpsNav />
        </div>
      </header>
      <main className="mx-auto grid w-full max-w-6xl gap-6 px-6 py-8">{children}</main>
    </div>
  );
}
