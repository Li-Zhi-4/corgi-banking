import type { ComponentProps } from "react";
import * as Ui from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * The shadcn table with the owner History table's look: light #eceff2 rules, small muted headers
 * and tabular numbers. Ops pages import from here instead of `@/components/ui/table`.
 */

export function Table({ className, ...props }: ComponentProps<typeof Ui.Table>) {
  return <Ui.Table className={cn("tabular-nums", className)} {...props} />;
}

export function TableHeader({ className, ...props }: ComponentProps<typeof Ui.TableHeader>) {
  return <Ui.TableHeader className={cn("[&_tr]:border-[#eceff2] [&_tr]:hover:bg-transparent", className)} {...props} />;
}

export function TableBody(props: ComponentProps<typeof Ui.TableBody>) {
  return <Ui.TableBody {...props} />;
}

export function TableFooter({ className, ...props }: ComponentProps<typeof Ui.TableFooter>) {
  return <Ui.TableFooter className={cn("border-[#eceff2] bg-[#f7f8f9]", className)} {...props} />;
}

export function TableRow({ className, ...props }: ComponentProps<typeof Ui.TableRow>) {
  return <Ui.TableRow className={cn("border-[#eceff2] hover:bg-[#f7f8f9]", className)} {...props} />;
}

export function TableHead({ className, ...props }: ComponentProps<typeof Ui.TableHead>) {
  return <Ui.TableHead className={cn("h-9 text-xs font-medium text-muted-foreground", className)} {...props} />;
}

export function TableCell(props: ComponentProps<typeof Ui.TableCell>) {
  return <Ui.TableCell {...props} />;
}
