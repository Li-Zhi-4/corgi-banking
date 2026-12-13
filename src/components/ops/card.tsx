import type { ComponentProps } from "react";
import * as Ui from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The shadcn card drawn like the owner `FigureCard`: a flat white box with a light #eceff2 border
 * and rounded-xl corners, no ring. Ops pages import cards from here.
 */
export function Card({ className, ...props }: ComponentProps<typeof Ui.Card>) {
  return <Ui.Card className={cn("rounded-xl border border-[#eceff2] bg-white ring-0", className)} {...props} />;
}

export { CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
