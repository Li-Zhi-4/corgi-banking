"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { type PlaidLinkOnSuccessMetadata, usePlaidLink } from "react-plaid-link";
import { createLinkTokenAction, linkBankAction } from "@/app/actions/payments";
import { Button } from "@/components/ui/button";

/**
 * Plaid Link (sandbox). Gets a link token from the server, opens Link, and hands the public token
 * straight back to the server, which exchanges it. The access token never reaches the browser.
 * Sandbox sign-in: user_good / pass_good.
 */
/** The secondary page-action pill (next to Send transfer). */
const ACTION_PILL =
  "inline-flex h-9 items-center gap-2 rounded-full border border-[#e4e4e7] bg-white px-4 text-sm font-medium text-[#191919] hover:bg-[#f7f7f8] disabled:opacity-60";

/**
 * Starts Plaid Link and links the account the owner picks. Shared by the Link bank button and the
 * Add recipient menu.
 */
export function useLinkBank() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const onSuccess = useCallback(
    async (publicToken: string | null, metadata: PlaidLinkOnSuccessMetadata) => {
      if (!publicToken) return;
      setBusy(true);
      const result = await linkBankAction(publicToken, metadata.accounts[0]?.id ?? null);
      setMessage({ ok: result.ok, text: result.message });
      setToken(null);
      setBusy(false);
      router.refresh();
    },
    [router],
  );

  const { open, ready } = usePlaidLink({
    token,
    onSuccess,
    onExit: () => {
      setToken(null);
      setBusy(false);
    },
  });

  useEffect(() => {
    if (token && ready) open();
  }, [token, ready, open]);

  async function start() {
    setBusy(true);
    setMessage(null);
    const result = await createLinkTokenAction();
    if (result.ok) setToken(result.linkToken);
    else {
      setMessage({ ok: false, text: result.message });
      setBusy(false);
    }
  }

  return { start, busy, message };
}

export function LinkBankButton({ label = "Link bank with Plaid", variant = "default" }: { label?: string; variant?: "default" | "action" }) {
  const { start, busy, message } = useLinkBank();

  if (variant === "action") {
    return (
      <div className="grid justify-items-start gap-1">
        <button
          type="button"
          onClick={start}
          disabled={busy}
          className={ACTION_PILL}
        >
          <Plus className="size-4" aria-hidden />
          {busy ? "Linking…" : label}
        </button>
        {message ? (
          <p role="status" className={message.ok ? "text-xs" : "text-xs text-destructive"}>
            {message.text}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      <div>
        <Button type="button" onClick={start} disabled={busy}>
          {busy ? "Linking…" : label}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Plaid sandbox: sign in with <code className="font-mono">user_good</code> / <code className="font-mono">pass_good</code>{" "}
        and pick Plaid Checking.
      </p>
      {message ? (
        <p role="status" className={message.ok ? "text-sm" : "text-sm text-destructive"}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
