import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { BreakdownTable } from "@/components/owner/breakdown-table";
import { FIGURE_INFO } from "@/components/owner/figures";
import { Money } from "@/components/owner/money";
import { FIGURES, getBreakdown, isFigure } from "@/lib/ledger/breakdown";
import { loadOwner } from "@/lib/owner/load";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function ExplainPage({ params }: PageProps<"/app/explain/[figure]">) {
  const { figure } = await params;
  if (!isFigure(figure)) notFound();
  const { db, account } = await loadOwner();
  if (!account) redirect("/app");
  const breakdown = await getBreakdown(db, account.id, figure);
  const info = FIGURE_INFO[figure];

  return (
    <>
      <section className="grid gap-2">
        <Link href="/app" className="text-sm text-muted-foreground underline underline-offset-2">
          ← Overview
        </Link>
        <h1 className="text-xl font-semibold">
          How was this calculated? {info.label}: <Money cents={breakdown.figureCents} />
        </h1>
        <p className="text-sm text-muted-foreground">{info.formula}</p>
        <p className="text-sm text-muted-foreground">
          {figure === "pending-incoming"
            ? "Each item is an Increase object still pending at the bank. Nothing here is in the ledger yet."
            : "Every line below is a row in the append-only ledger, oldest first. Lines written by one Increase event are one step, and the total is shown after each step: a settlement that shrinks a hold and posts its charge together moves the total once. effective_at is when it happened at Increase; recorded_at is when we wrote it."}
        </p>
        <nav className="flex flex-wrap gap-1 text-sm" aria-label="Figures">
          {FIGURES.map((f) => (
            <Link
              key={f}
              href={`/app/explain/${f}`}
              aria-current={f === figure ? "page" : undefined}
              className={cn("rounded-md border px-2.5 py-1 hover:bg-muted", f === figure && "bg-muted font-medium")}
            >
              {FIGURE_INFO[f].label}
            </Link>
          ))}
        </nav>
      </section>
      <BreakdownTable breakdown={breakdown} label={info.label} />
    </>
  );
}
