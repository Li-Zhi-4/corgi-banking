import Link from "next/link";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import type { Figure } from "@/lib/ledger/breakdown";
import { FIGURE_INFO } from "./figures";
import { Money } from "./money";

/** One Overview figure: label, amount, one-line explanation, and the link to its breakdown. */
export function FigureCard({ figure, cents }: { figure: Figure; cents: number }) {
  const info = FIGURE_INFO[figure];
  return (
    <Card>
      <CardHeader>
        <CardDescription>{info.label}</CardDescription>
        <CardTitle className="text-2xl">
          <Money cents={cents} />
        </CardTitle>
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground">{info.explanation}</CardContent>
      <CardFooter className="border-t py-3">
        <Link href={`/app/explain/${figure}`} className="text-xs underline underline-offset-2">
          How was this calculated?
        </Link>
      </CardFooter>
    </Card>
  );
}
