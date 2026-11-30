"use client";

import { Banknote, CalendarClock, Clock, RefreshCw, Scale } from "lucide-react";
import { useNextSlotLabel } from "../layout/next-slot";
import { PAY_ON_DELIVERY } from "@freshbasket/shared";

/** "Delivery Today, 12–3 PM" under the product name (the next slot that can still be booked). */
export function DeliveryPill() {
  const slot = useNextSlotLabel();
  if (!slot) return null;
  return (
    <p className="inline-flex items-center gap-1.5 rounded-full bg-lime-100 px-3 py-1 text-[0.8125rem] font-semibold text-forest-900">
      <Clock className="size-3.5 text-leaf-600" aria-hidden /> Delivery {slot}
    </p>
  );
}

/** Short reasons to order here — only things the store really does. */
export function WhyShop({ codEnabled }: { codEnabled: boolean }) {
  const rows = [
    // Owner's trust lines, on every product page.
    { icon: <RefreshCw className="size-5" aria-hidden />, title: "Same-day replacement if not fresh", text: "WhatsApp us a photo — we put it right." },
    { icon: <Scale className="size-5" aria-hidden />, title: "Full weight guaranteed", text: "Size may vary slightly." },
    { icon: <CalendarClock className="size-5" aria-hidden />, title: "Choose your delivery slot", text: "Pick a time that suits you at checkout." },
    ...(codEnabled ? [{ icon: <Banknote className="size-5" aria-hidden />, title: PAY_ON_DELIVERY.title, text: `${PAY_ON_DELIVERY.short}.` }] : []),
  ];
  return (
    <section aria-labelledby="why-shop" className="mt-6 border-t border-line pt-5">
      <h2 id="why-shop" className="font-sans text-base font-bold text-ink">Why shop from us?</h2>
      <ul className="mt-3 space-y-3">
        {rows.map((r) => (
          <li key={r.title} className="flex items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-lime-100 text-forest-800">{r.icon}</span>
            <span className="leading-tight">
              <span className="block text-sm font-semibold text-ink">{r.title}</span>
              <span className="text-xs text-muted">{r.text}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
