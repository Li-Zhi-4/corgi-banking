import { OwnerMain } from "@/components/owner/owner-main";
import { OwnerSidebar } from "@/components/owner/owner-sidebar";
import { SheetSlot } from "@/components/owner/sheet";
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
    <div className="flex min-h-full flex-1">
      <OwnerSidebar businessName={account?.name ?? null} email={session.email} />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-[#eceff2] bg-white">
          <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-end gap-2 px-6">
            {account ? <SyncButton size="sm" /> : null}
            <SandboxDrawer account={account ? { name: account.name, cardLast4: account.card?.last4 ?? null } : null} options={options} />
          </div>
        </header>
        <OwnerMain>{children}</OwnerMain>
      </div>
      <SheetSlot />
      <AutoSync active={(balances?.pendingIncomingCents ?? 0) > 0} />
    </div>
  );
}
