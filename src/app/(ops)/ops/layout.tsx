import { OpsSidebar } from "@/components/ops/ops-sidebar";
import { SheetSlot } from "@/components/owner/sheet";
import { SandboxDrawer } from "@/components/sandbox/sandbox-drawer";
import { SyncButton } from "@/components/sandbox/sync-button";
import { loadOps } from "@/lib/ops/load";
import { getDrawerOptions } from "@/lib/sandbox/options";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The ops shell, built like the owner's: sidebar, 64px top bar, full-width content laid out in bands, and the right rail. */
export default async function OpsLayout({ children }: LayoutProps<"/ops">) {
  const { session, db, account, scope } = await loadOps();
  const options = account ? await getDrawerOptions(db, account.id) : null;

  return (
    <div className="flex min-h-full flex-1">
      <OpsSidebar
        customers={scope.customers}
        selectedCustomerId={scope.customer?.id ?? null}
        displayName={session.displayName}
        email={session.email}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-[#eceff2] bg-white">
          <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-end gap-2 px-6">
            {account ? <SyncButton size="sm" /> : null}
            <SandboxDrawer
              role="ops"
              account={account ? { name: account.name, cardLast4: account.card?.last4 ?? null } : null}
              options={options}
            />
          </div>
        </header>
        {/* Every ops page lays itself out in full-width bands (`Band`), so there's no centred wrapper here. */}
        <main className="flex min-w-0 flex-1 flex-col">{children}</main>
      </div>
      <SheetSlot />
    </div>
  );
}
