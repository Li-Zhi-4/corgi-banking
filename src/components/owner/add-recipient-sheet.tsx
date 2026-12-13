"use client";

import { useActionState, useId } from "react";
import { addRecipientAction } from "@/app/actions/payments";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetSection } from "./sheet";

const SELECT =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * Add recipient (`?sheet=recipient`): someone else's bank account, typed in by routing and account
 * number. Increase saves it as an External Account; nothing checks that it belongs to the name.
 */
export function AddRecipientSheet({ closeHref }: { closeHref: string }) {
  const ids = { name: useId(), holder: useId(), routing: useId(), account: useId(), funding: useId() };
  const [state, action, pending] = useActionState(addRecipientAction, null);

  return (
    <Sheet kind="Transfers" title="Add recipient" closeHref={closeHref}>
      <SheetSection className="grid gap-1">
        <p className="text-sm text-[#4e4e4e]">
          A person or business you want to pay, by their bank&apos;s routing number and their account number. To move
          money to an account of your own, pick &ldquo;Your own bank account&rdquo; under Add recipient instead.
        </p>
      </SheetSection>
      <SheetSection>
        <form action={action} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor={ids.name}>Name</Label>
            <Input id={ids.name} name="name" maxLength={40} placeholder="Maple Roasters" required autoComplete="off" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={ids.holder}>Recipient is a</Label>
            <select id={ids.holder} name="holder" defaultValue="business" className={SELECT}>
              <option value="business">Business</option>
              <option value="individual">Person</option>
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={ids.routing}>Routing number</Label>
            <Input id={ids.routing} name="routingNumber" inputMode="numeric" maxLength={11} placeholder="9 digits" required autoComplete="off" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={ids.account}>Account number</Label>
            <Input id={ids.account} name="accountNumber" inputMode="numeric" maxLength={20} placeholder="4 to 17 digits" required autoComplete="off" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={ids.funding}>Account type</Label>
            <select id={ids.funding} name="funding" defaultValue="checking" className={SELECT}>
              <option value="checking">Checking</option>
              <option value="savings">Savings</option>
            </select>
          </div>
          <p className="text-xs text-muted-foreground">
            Sandbox: any valid routing number works, e.g. <code className="font-mono">101050001</code>, with any account number.
            Nothing checks that the account belongs to this name; a real bank would verify it first.
          </p>
          {state && !state.ok ? (
            <p role="alert" className="text-sm text-destructive">
              {state.message}
            </p>
          ) : null}
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? "Adding…" : "Add recipient"}
            </Button>
          </div>
        </form>
      </SheetSection>
    </Sheet>
  );
}
