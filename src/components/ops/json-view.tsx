/**
 * Pretty-printed JSON (an Increase object, an event body, an audit row's before and after) in a
 * scrollable block that can be folded away. A native <details>, so it works in server components.
 */
export function JsonView({ value, collapsed = false }: { value: unknown; collapsed?: boolean }) {
  return (
    <details open={!collapsed} className="rounded-xl border border-[#eceff2] bg-[#f7f8f9] text-xs">
      <summary className="cursor-pointer px-3 py-2 font-medium text-muted-foreground select-none">JSON</summary>
      <pre className="max-h-96 overflow-auto border-t border-[#eceff2] px-3 py-2 font-mono leading-relaxed">{toJson(value)}</pre>
    </details>
  );
}

function toJson(value: unknown): string {
  if (value === undefined) return "undefined";
  // bigint cents from the database aren't JSON; show them as strings rather than failing.
  return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v), 2);
}
