"use client";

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
export function LinkBankButton({ label = "Link bank with Plaid" }: { label?: string }) {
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
