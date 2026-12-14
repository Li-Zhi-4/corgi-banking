"use client";

import { Check, Copy } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

/**
 * An ID with a copy button: one click puts the full ID on the clipboard. The table shows only the
 * last 8 characters (enough to tell IDs apart); the full ID shows on hover and is what gets copied.
 * Links when `href` is given.
 */
export function CopyId({ id, label, href }: { id: string; label?: string; href?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked: the text is still selectable.
    }
  }

  const text = <code className="whitespace-nowrap font-mono text-xs">{id.length > 10 ? `…${id.slice(-8)}` : id}</code>;
  return (
    <span className="flex min-w-0 items-center gap-1">
      {label ? <span className="shrink-0 text-[11px] text-muted-foreground">{label}</span> : null}
      {href ? (
        <Link href={href} title={id} className="underline-offset-2 hover:underline">
          {text}
        </Link>
      ) : (
        <span title={id}>{text}</span>
      )}
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? `Copied ${id}` : `Copy ${id}`}
        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-[#f7f7f8] hover:text-foreground"
      >
        {copied ? <Check className="size-3.5 text-[#15803d]" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      </button>
    </span>
  );
}
