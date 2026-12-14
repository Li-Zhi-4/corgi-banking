"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";

/**
 * A `datetime-local` picker for a GET form that submits an ISO instant. The picker shows the
 * browser's local time; the hidden field carries `new Date(local).toISOString()`, so the server
 * never has to guess the time zone. Empty submits nothing (meaning "now" or "no bound").
 */
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** `inline`: no time-zone line under the picker (it moves to the picker's tooltip), for one-row forms. */
export function LocalDateTimeInput({
  name,
  defaultIso,
  id,
  inline,
}: {
  name: string;
  defaultIso?: string | null;
  id?: string;
  inline?: boolean;
}) {
  const [local, setLocal] = useState("");
  const [zone, setZone] = useState<string | null>(null);
  // The server doesn't know the browser's zone, so the local value is filled in after mount.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the browser's zone needs the browser
    setLocal(defaultIso ? toLocalInput(defaultIso) : "");
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  }, [defaultIso]);
  const parsed = local ? new Date(local) : null;
  const iso = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : "";
  const input = (
    <Input
      id={id}
      type="datetime-local"
      step={1}
      value={local}
      onChange={(e) => setLocal(e.target.value)}
      title={inline && zone ? `Your time zone: ${zone}` : undefined}
      className={inline ? "h-8 w-56" : "w-56"}
    />
  );
  if (inline) {
    return (
      <>
        {input}
        {iso ? <input type="hidden" name={name} value={iso} /> : null}
      </>
    );
  }
  return (
    <div className="grid gap-1">
      {input}
      {iso ? <input type="hidden" name={name} value={iso} /> : null}
      <span className="text-xs text-muted-foreground">{zone ? `Your time zone: ${zone}` : " "}</span>
    </div>
  );
}
