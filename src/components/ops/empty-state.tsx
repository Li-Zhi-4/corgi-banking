/** What a list or panel shows when there is nothing in it. */
export function EmptyState({ title, hint }: { title: string; hint?: React.ReactNode }) {
  return (
    <div className="grid gap-1 rounded-xl border border-dashed border-[#e4e4e7] px-6 py-10 text-center">
      <p className="text-sm font-medium">{title}</p>
      {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
