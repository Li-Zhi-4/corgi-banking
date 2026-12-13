import { SignedInAs } from "@/components/auth/sign-out-button";
import { OwnerNav } from "@/components/owner/owner-nav";
import { SandboxDrawer } from "@/components/sandbox/sandbox-drawer";
import { AutoSync, SyncButton } from "@/components/sandbox/sync-button";
import { getBalances } from "@/lib/ledger/balances";
import { loadOwner } from "@/lib/owner/load";
import { getDrawerOptions } from "@/lib/sandbox/options";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function OwnerLayout({ children }: LayoutProps<"/app">) {
  const { session, db, account } = await loadOwner();
  const [options, balances] = account
    ? await Promise.all([getDrawerOptions(db, account.id), getBalances(db, account.id)])
    : [null, null];

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="border-b">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="flex flex-wrap items-center gap-6">
            <div className="grid">
              <span className="text-sm font-semibold">Corgi Banking</span>
              <span className="text-xs text-muted-foreground">{account ? account.name : "No account open"}</span>
            </div>
            {account ? <OwnerNav /> : null}
          </div>
          <div className="flex items-center gap-2">
            {account ? <SyncButton size="sm" /> : null}
            <SignedInAs session={session} />
            <SandboxDrawer account={account ? { name: account.name, cardLast4: account.card?.last4 ?? null } : null} options={options} />
          </div>
        </div>
      </header>
      <main className="mx-auto grid w-full max-w-6xl gap-6 px-6 py-8">{children}</main>
      <AutoSync active={(balances?.pendingIncomingCents ?? 0) > 0} />
    </div>
  );
}
