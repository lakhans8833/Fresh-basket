"use client";

import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { formatSlotTime, istDateString, addDays, type SlotOption } from "@freshbasket/shared";
import { api } from "@/lib/client/api";

// Shared by every badge on the page, but only for a few minutes: slots close as the day goes on and a
// tab (or the installed app) can stay open for hours.
const MAX_AGE_MS = 3 * 60_000;
let cached: Promise<SlotOption[]> | null = null;
let cachedAt = 0;
const loadSlots = () => {
  if (cached && Date.now() - cachedAt > MAX_AGE_MS) cached = null;
  if (!cached) {
    cachedAt = Date.now();
    cached = api<{ slots: SlotOption[] }>("/api/delivery/slots").then((r) => r.slots).catch(() => { cached = null; return []; });
  }
  return cached;
};

export function dayWord(date: string) {
  const today = istDateString(new Date());
  if (date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  return new Date(`${date}T00:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

/** "5 PM–8 PM" → "5–8 PM" when both ends share AM/PM. */
export function range(start: string, end: string) {
  const a = formatSlotTime(start), b = formatSlotTime(end);
  const [am, bm] = [a.slice(-2), b.slice(-2)];
  return am === bm ? `${a.slice(0, -3)}–${b}` : `${a}–${b}`;
}

/** "Today, 5–8 PM" for the first slot that can still be booked, or null while loading / none. */
export function useNextSlotLabel() {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      void loadSlots().then((s) => {
        const x = s.find((y) => y.available);
        if (live) setLabel(x ? `${dayWord(x.date)}, ${range(x.startTime, x.endTime)}` : null);
      });
    load();
    const t = setInterval(load, MAX_AGE_MS);
    const onShow = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      live = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);
  return label;
}

/** "Next delivery: Today, 5–8 PM" — the first slot that can still be booked (like a quick-commerce ETA, but honest for slots). */
export function NextSlot({ className }: { className?: string }) {
  const [slot, setSlot] = useState<SlotOption | null>(null);
  useEffect(() => {
    let live = true;
    void loadSlots().then((s) => live && setSlot(s.find((x) => x.available) ?? null));
    return () => { live = false; };
  }, []);
  if (!slot) return null;
  return (
    <p className={className}>
      <Clock className="size-4 shrink-0 text-lime-300" aria-hidden />
      <span className="truncate">
        <span className="hidden sm:inline">Next delivery: </span>
        <span className="sr-only sm:hidden">Next delivery: </span>
        <b className="font-semibold">{dayWord(slot.date)}, {range(slot.startTime, slot.endTime)}</b>
      </span>
    </p>
  );
}
