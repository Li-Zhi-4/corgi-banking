"use client";

import { Popover } from "@base-ui/react/popover";
import { Building2, Check, ChevronsUpDown, Search, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setOpsCustomerAction } from "@/app/actions/ops-scope";
import { cn } from "@/lib/utils";

export interface SwitcherCustomer {
  id: string;
  name: string;
  isOwnerAccount: boolean;
}

const ALL = "all";

/**
 * The sidebar's customer picker: "All customers" or one business. Every ops page filters by the
 * choice (kept in a cookie). Type to search by name.
 */
export function CustomerSwitcher({ customers, selectedId }: { customers: SwitcherCustomer[]; selectedId: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pending, startTransition] = useTransition();

  const selected = customers.find((c) => c.id === selectedId) ?? null;
  const q = query.trim().toLowerCase();
  const matches = customers.filter((c) => c.name.toLowerCase().includes(q));
  const showAll = q === "" || "all customers".includes(q);

  function choose(value: string) {
    setOpen(false);
    setQuery("");
    startTransition(async () => {
      await setOpsCustomerAction(value);
      router.refresh();
    });
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <Popover.Trigger
        className={cn(
          "-mx-2 flex w-[calc(100%+16px)] items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-[#f7f7f8] data-[popup-open]:bg-[#f7f7f8]",
          pending && "opacity-60",
        )}
        aria-label={`Customer: ${selected?.name ?? "All customers"}. Change customer`}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{selected?.name ?? "All customers"}</span>
          <span className="block text-xs text-muted-foreground">
            {selected ? "Customer" : `${customers.length} customer${customers.length === 1 ? "" : "s"}`}
          </span>
        </span>
        <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="start" className="z-50">
          <Popover.Popup className="w-64 rounded-xl border border-[#eceff2] bg-white p-1.5 shadow-lg outline-none">
            <label className="mb-1 flex items-center gap-2 rounded-lg border border-[#e4e4e7] px-2.5">
              <Search className="size-3.5 text-muted-foreground" aria-hidden />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (matches[0]) choose(matches[0].id);
                    else if (showAll) choose(ALL);
                  }
                }}
                placeholder="Search customers"
                aria-label="Search customers"
                className="h-8 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </label>
            <ul role="listbox" aria-label="Customers" className="grid gap-0.5">
              {showAll ? (
                <Option label="All customers" icon={<Users className="size-4" aria-hidden />} selected={!selected} onSelect={() => choose(ALL)} />
              ) : null}
              {matches.map((c) => (
                <Option
                  key={c.id}
                  label={c.name}
                  hint={c.isOwnerAccount ? "Demo owner's account" : undefined}
                  icon={<Building2 className="size-4" aria-hidden />}
                  selected={c.id === selected?.id}
                  onSelect={() => choose(c.id)}
                />
              ))}
              {!showAll && matches.length === 0 ? <li className="px-2.5 py-2 text-sm text-muted-foreground">No customers match.</li> : null}
            </ul>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Option({
  label,
  hint,
  icon,
  selected,
  onSelect,
}: {
  label: string;
  hint?: string;
  icon: React.ReactNode;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li role="option" aria-selected={selected}>
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-[#f7f7f8] focus-visible:bg-[#f7f7f8] focus-visible:outline-none"
      >
        <span className="text-[#cc4a00]">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate">{label}</span>
          {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
        </span>
        {selected ? <Check className="size-4 text-[#cc4a00]" aria-hidden /> : null}
      </button>
    </li>
  );
}
