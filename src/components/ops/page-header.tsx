import { Band } from "@/components/owner/band";

/**
 * The title band of every ops page, as on the owner Overview: a heading, an optional line of
 * description, and optional actions on the right. `back` is a small link above the title.
 */
export function PageHeader({
  title,
  description,
  actions,
  back,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  back?: React.ReactNode;
}) {
  return (
    <Band className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-7">
      <div className="grid min-w-0 max-w-3xl gap-1">
        {back ? <div className="text-sm text-muted-foreground">{back}</div> : null}
        <h1 className="text-xl font-semibold">{title}</h1>
        {description ? <div className="text-sm text-muted-foreground">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </Band>
  );
}

/** The page's one main action, in Corgi's accent (as "Send payment" on the owner Overview). Add to a Button or link. */
export const PRIMARY_ACTION =
  "rounded-full bg-[#cc4a00] px-4 text-white hover:bg-[#b34100] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cc4a00] disabled:opacity-60";
