"use client";

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { formatINR, unitPriceLabel, type ProductSummary } from "@freshbasket/shared";
import { percentOff } from "../ui/price";
import { cn } from "../ui/cn";

type Variant = ProductSummary["variants"][number];

/**
 * Pack-size dropdown (500 g / 1 kg …). Each option shows its own price, MRP and % off,
 * all taken from the weight options entered in Admin → Products.
 * With a single option it renders as a plain label.
 */
export function PackSizeSelect({
  product, value, onChange, className, compact,
}: { product: ProductSummary; value: string; onChange: (id: string) => void; className?: string; /** Small chip (shop cards); the list opens as a sheet on phones. */ compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  /** Where the list is drawn. It is portalled to <body> so a scrolling row (home rails) can't clip it. */
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const variants = product.variants;
  const selected = variants.find((v) => v.id === value) ?? variants[0];

  // Place the list next to its button (below, or above when there's no room). Compact chips on phones keep
  // the bottom sheet. Bug fixed (11 Dec 2026): inside the horizontally scrolling home rails the list was
  // clipped by the row, and focusing it scrolled the whole row up, hiding the product photos and names.
  function placeList(): CSSProperties | null {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return null;
    if (compact && !window.matchMedia("(min-width: 640px)").matches) {
      return { position: "fixed", left: 12, right: 12, bottom: 80, maxHeight: "60vh" };
    }
    const width = Math.max(compact ? 224 : 208, b.width);
    const left = Math.min(Math.max(8, b.left), window.innerWidth - width - 8);
    const below = window.innerHeight - b.bottom - 12, above = b.top - 12;
    const up = below < 240 && above > below;
    return up
      ? { position: "fixed", left, width, bottom: window.innerHeight - b.top + 4, maxHeight: Math.min(420, above) }
      : { position: "fixed", left, width, top: b.bottom + 4, maxHeight: Math.min(420, below) };
  }

  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) => rootRef.current?.contains(t as Node) || listRef.current?.contains(t as Node);
    const onDown = (e: PointerEvent) => {
      if (!inside(e.target)) setOpen(false);
    };
    // The page (or a rail) scrolling away from the button closes the list, like a native select.
    const onScroll = (e: Event) => {
      if (!inside(e.target)) setOpen(false);
    };
    const onResize = () => setPos(placeList());
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    listRef.current?.focus({ preventScroll: true }); // never scroll the row to reach the list
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- placeList reads refs only
  }, [open]);

  if (!selected) return null;

  if (variants.length <= 1) {
    if (compact) return <p className={cn("relative z-10 inline-flex h-7 items-center text-xs text-muted", className)}>{selected.label}</p>;
    return (
      <p className={cn("relative z-10 flex h-9 items-center rounded-lg bg-sage-50 px-3 text-sm text-ink-soft", className)}>
        {selected.label}
      </p>
    );
  }

  function openList() {
    setActive(Math.max(0, variants.findIndex((v) => v.id === selected!.id)));
    setPos(placeList());
    setOpen(true);
  }
  function choose(v: Variant) {
    onChange(v.id);
    setOpen(false);
    btnRef.current?.focus();
  }
  function onListKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(variants.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Home") { e.preventDefault(); setActive(0); }
    else if (e.key === "End") { e.preventDefault(); setActive(variants.length - 1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(variants[active]!); }
    else if (e.key === "Escape" || e.key === "Tab") { setOpen(false); if (e.key === "Escape") btnRef.current?.focus(); }
  }

  return (
    <div ref={rootRef} className={cn("relative z-10", open && (compact ? "z-[70] sm:z-30" : "z-30"), className)}>
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`Pack size for ${product.name}: ${selected.label}`}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); openList(); } }}
        className={cn(
          compact
            ? // 28 px chip, but the tap area reaches 44 px (invisible ::before above and below).
              "relative inline-flex h-7 max-w-full items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors before:absolute before:inset-x-0 before:-inset-y-2 before:content-['']"
            : "flex h-9 w-full items-center justify-between gap-2 rounded-lg border px-3 text-left text-sm font-medium transition-colors",
          open ? "border-forest-900 bg-forest-900 text-white" : compact ? "border-line bg-white text-ink-soft hover:border-forest-800" : "border-forest-800/30 bg-lime-50 text-ink hover:border-forest-800",
        )}
      >
        <span className="truncate">{selected.label}</span>
        <ChevronDown className={cn(compact ? "size-3.5" : "size-4", "shrink-0 transition-transform", open && "rotate-180")} aria-hidden />
      </button>

      {open && pos ? createPortal(
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-label={`Pack sizes for ${product.name}`}
          aria-activedescendant={`${listId}-${active}`}
          onKeyDown={onListKey}
          style={pos}
          className="z-[80] space-y-1.5 overflow-y-auto rounded-xl border border-line bg-white p-2 shadow-[var(--shadow-lift)] outline-none"
        >
          {variants.map((v, i) => {
            const pct = percentOff(v.price, v.mrp);
            const isSel = v.id === selected.id;
            const out = v.stock <= 0;
            return (
              <li
                key={v.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={isSel}
                onPointerEnter={() => setActive(i)}
                onClick={() => choose(v)}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2",
                  isSel ? "border-leaf-600 bg-lime-50/60" : "border-line",
                  i === active && !isSel && "bg-sage-50",
                )}
              >
                {/* Compact row: size + price on one line, % off and ₹/kg under it — 4 sizes fit without scrolling. */}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">{v.label}</span>
                    <span className="flex items-baseline gap-1.5">
                      {v.mrp && v.mrp > v.price ? <s className="text-xs text-muted tabular-nums">{formatINR(v.mrp)}</s> : null}
                      <span className="text-[0.9375rem] font-bold tabular-nums text-ink">{formatINR(v.price)}</span>
                    </span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-2 text-[0.6875rem] tabular-nums text-muted">
                    {pct ? <span className="rounded bg-lime-100 px-1.5 py-px font-semibold text-forest-800">{pct}% OFF</span> : null}
                    {unitPriceLabel(v.price, v.label) ? <span>{unitPriceLabel(v.price, v.label)}</span> : null}
                    {out ? <span className="font-medium text-danger">Out of stock</span> : null}
                  </span>
                </span>
                {isSel ? <Check className="size-4 shrink-0 text-leaf-600" aria-hidden /> : <span className="size-4 shrink-0" aria-hidden />}
              </li>
            );
          })}
        </ul>,
        document.body,
      ) : null}
    </div>
  );
}
