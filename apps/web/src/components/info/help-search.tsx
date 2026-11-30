"use client";

import { useState } from "react";
import { Search } from "lucide-react";

/**
 * "Search help" box: hides the questions (and empty sections) on the Help page that don't contain the
 * typed words. Works on the page as rendered, so the answers stay in one place (the Help page itself).
 */
export function HelpSearch({ containerId }: { containerId: string }) {
  const [q, setQ] = useState("");
  const [shown, setShown] = useState<number | null>(null);
  function search(value: string) {
    setQ(value);
    const root = document.getElementById(containerId);
    if (!root) return;
    const words = value.toLowerCase().split(/\s+/).filter(Boolean);
    let count = 0;
    root.querySelectorAll<HTMLElement>("section[data-help-section]").forEach((sec) => {
      let visible = 0;
      sec.querySelectorAll<HTMLDetailsElement>("details").forEach((d) => {
        const hit = words.every((w) => (d.textContent ?? "").toLowerCase().includes(w));
        d.hidden = !hit;
        if (words.length && hit) d.open = true;
        if (hit) visible++;
      });
      sec.hidden = visible === 0;
      count += visible;
    });
    setShown(words.length ? count : null);
  }
  return (
    <div className="mt-6">
      <label htmlFor="help-search" className="sr-only">Search help</label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-muted" aria-hidden />
        <input
          id="help-search"
          type="search"
          value={q}
          onChange={(e) => search(e.target.value)}
          placeholder="Search help — e.g. slot, PIN, refund"
          className="h-12 w-full rounded-xl border border-line bg-white pl-11 pr-4 text-[0.9375rem] text-ink focus:border-forest-700 focus:outline-none focus:ring-2 focus:ring-forest-700/20"
        />
      </div>
      <p role="status" className="mt-2 min-h-5 text-sm text-muted">
        {shown === null ? "" : shown === 0 ? "No answers match. Try other words, or WhatsApp us below." : `${shown} ${shown === 1 ? "answer" : "answers"} found`}
      </p>
    </div>
  );
}
