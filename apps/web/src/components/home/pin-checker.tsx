"use client";

import { useState, type FormEvent } from "react";
import { CheckCircle2, MapPin, XCircle } from "lucide-react";
import { buildWhatsAppUrl, isValidPincode, normalizePincode } from "@freshbasket/shared";
import { useCart } from "../cart/cart-context";
import { checkPincode } from "../layout/delivery-location";
import { dayWord, range } from "../layout/next-slot";
import { WhatsAppIcon } from "../ui/whatsapp-icon";

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; area: string; slot: string | null }
  | { status: "no"; pin: string }
  | { status: "error"; message: string };

/**
 * Hero PIN checker. Uses the SAME check as the header location dialog and checkout (/api/delivery/check,
 * i.e. the delivery areas in Admin → Delivery, also listed on the Delivery policy page).
 */
export function PinChecker({ whatsapp, storeName }: { whatsapp: string | null; storeName: string }) {
  const [pin, setPin] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });
  const { setLocation } = useCart();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const p = normalizePincode(pin);
    if (!isValidPincode(p)) return setState({ status: "error", message: "Enter a valid 6-digit PIN code." });
    setState({ status: "loading" });
    try {
      const r = await checkPincode(p);
      if (!r.serviceable) return setState({ status: "no", pin: p });
      setLocation({ pincode: r.area.pincode, areaName: r.area.areaName, city: r.area.city });
      const next = r.nextSlots[0];
      setState({ status: "ok", area: r.area.areaName, slot: next ? `${dayWord(next.date)}'s ${range(next.startTime, next.endTime)} slot is available.` : null });
    } catch (err) {
      setState({ status: "error", message: (err as Error).message });
    }
  }

  return (
    <div>
      <form onSubmit={submit} className="flex gap-2" aria-label="Check delivery for your PIN code">
        <label htmlFor="hero-pin" className="sr-only">PIN code</label>
        <div className="relative min-w-0 flex-1">
          <MapPin className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-forest-800" aria-hidden />
          <input
            id="hero-pin"
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={6}
            placeholder="Enter PIN code"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
            className="h-12 w-full rounded-xl border border-line bg-white pl-10 pr-3 text-base tabular-nums text-ink focus:border-forest-700 focus:outline-none focus:ring-2 focus:ring-forest-700/20"
          />
        </div>
        <button type="submit" disabled={state.status === "loading"} className="h-12 shrink-0 rounded-xl bg-leaf-600 px-5 font-semibold text-white hover:bg-forest-800 disabled:opacity-60">
          {state.status === "loading" ? "Checking…" : "Check"}
        </button>
      </form>
      <div role="status" className="mt-2 min-h-6 text-[0.9375rem]">
        {state.status === "ok" ? (
          <p className="flex items-start gap-2 font-medium text-forest-900"><CheckCircle2 className="mt-0.5 size-5 shrink-0 text-leaf-600" aria-hidden /> Yes! We deliver to {state.area}.{state.slot ? ` ${state.slot}` : ""}</p>
        ) : state.status === "no" ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink">
            <XCircle className="size-5 shrink-0 text-danger" aria-hidden /> We don&apos;t deliver to your area yet.
            {whatsapp ? (
              <a
                href={buildWhatsAppUrl(whatsapp, `Hi ${storeName}, please notify me when you start delivering to PIN ${state.pin}.`)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-leaf-600 underline underline-offset-4"
              >
                <WhatsAppIcon className="size-4" /> Notify me on WhatsApp?
              </a>
            ) : null}
          </p>
        ) : state.status === "error" ? (
          <p className="text-danger">{state.message}</p>
        ) : null}
      </div>
    </div>
  );
}
