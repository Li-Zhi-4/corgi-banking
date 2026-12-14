import { Band } from "@/components/owner/band";
import { cn } from "@/lib/utils";

/** One full-width band of an ops page: a heading, its explanation, an optional action, then the content. */
export function Section({
  title,
  description,
  actions,
  children,
  className,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Band className={cn("grid grid-cols-[minmax(0,1fr)] gap-3 py-8", className)}>
      {title || description || actions ? (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-1">
            {title ? <h2 className="text-base font-medium">{title}</h2> : null}
            {description ? <p className="max-w-3xl text-sm text-muted-foreground">{description}</p> : null}
          </div>
          {actions}
        </div>
      ) : null}
      {children}
    </Band>
  );
}
