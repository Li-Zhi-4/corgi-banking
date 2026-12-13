/** Picker labels for business accounts: the active one first, archived ones marked. */
export function accountOptions(accounts: { id: string; name: string; status: string; increaseAccountId: string }[]) {
  return accounts.map((a) => ({
    value: a.id,
    label: `${a.name}${a.status === "archived" ? " (archived)" : " (active)"} · ${a.increaseAccountId}`,
  }));
}

/** An ISO instant from a query parameter, or null when missing or not a time. */
export function parseIsoParam(value: string | string[] | undefined): Date | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function stringParam(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw && raw.trim() !== "" ? raw.trim() : undefined;
}
