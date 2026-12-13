import Link from "next/link";

/** An Increase or internal ID, in monospace so it reads exactly. Links when `href` is given. */
export function IdText({ id, href }: { id: string; href?: string }) {
  const text = <code className="font-mono text-xs break-all">{id}</code>;
  if (!href) return text;
  return (
    <Link href={href} className="underline underline-offset-2 hover:text-foreground">
      {text}
    </Link>
  );
}
