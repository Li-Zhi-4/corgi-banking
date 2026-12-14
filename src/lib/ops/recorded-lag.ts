/** Recorded more than a minute after Increase's time: a late webhook, a resync, a replay or a fix. */
export function isLate(effectiveIso: string, recordedIso: string): boolean {
  return Date.parse(recordedIso) - Date.parse(effectiveIso) > 60_000;
}

/** How long after Increase's time we wrote the journal: "recorded at once", "recorded 4s later". */
export function recordedLag(effectiveIso: string, recordedIso: string): string {
  const seconds = Math.round((Date.parse(recordedIso) - Date.parse(effectiveIso)) / 1000);
  if (seconds < 1) return "recorded at once";
  if (seconds < 60) return `recorded ${seconds}s later`;
  if (seconds < 3600) return `recorded ${Math.round(seconds / 60)} min later`;
  if (seconds < 86_400) return `recorded ${Math.round(seconds / 3600)} h later`;
  return `recorded ${Math.round(seconds / 86_400)} d later`;
}
