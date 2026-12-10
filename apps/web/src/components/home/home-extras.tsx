import { BadgeCheck, Banknote, RefreshCw, Sun, Truck } from "lucide-react";
import { buildWhatsAppUrl, formatINR, formatSlotTime, PAY_ON_DELIVERY, type DeliveryArea, type SlotRule } from "@freshbasket/shared";
import { ButtonLink } from "../ui/button";
import { WhatsAppIcon } from "../ui/whatsapp-icon";
import { PinChecker } from "./pin-checker";
import { SectionHeader } from "./sections";

/** Brand line from the owner's brief. */
export const BRAND_TAGLINE = "Faridabad Ki Mandi, Ab Aapke Ghar.";
export const BRAND_PROMISE = "Fresh From Morning Mandi. No Handling Fee. No Surge.";

/** Top of the home page: headline, promise, PIN checker and the two main actions. */
export function HeroIntro({ whatsapp, storeName }: { whatsapp: string | null; storeName: string }) {
  return (
    <section aria-labelledby="hero-h" className="container-page pt-4 md:pt-6">
      <div className="rounded-[var(--radius-card)] bg-lime-50 p-5 sm:p-7 md:grid md:grid-cols-[1.1fr_1fr] md:items-center md:gap-8">
        <div>
          <h2 id="hero-h" className="text-[1.75rem] font-bold leading-tight text-forest-900 md:text-[2.25rem]">{BRAND_TAGLINE}</h2>
          <p className="mt-2 text-base text-ink-soft md:text-lg">{BRAND_PROMISE}</p>
          <div className="mt-4 hidden flex-wrap gap-3 md:flex">
            <ButtonLink href="/shop" size="lg">Shop Vegetables</ButtonLink>
            {whatsapp ? (
              <ButtonLink href={buildWhatsAppUrl(whatsapp, `Hi ${storeName}, I'd like to place an order.`)} variant="outline" size="lg" target="_blank" rel="noopener noreferrer">
                <WhatsAppIcon className="size-5 text-whatsapp" /> Order on WhatsApp
              </ButtonLink>
            ) : null}
          </div>
        </div>
        <div className="mt-4 md:mt-0">
          <p className="mb-2 text-sm font-semibold text-forest-900">Do we deliver to you? Check your PIN:</p>
          <PinChecker whatsapp={whatsapp} storeName={storeName} />
          <div className="mt-2 flex flex-wrap gap-2 md:hidden">
            <ButtonLink href="/shop" className="flex-1">Shop Vegetables</ButtonLink>
            {whatsapp ? (
              <ButtonLink href={buildWhatsAppUrl(whatsapp, `Hi ${storeName}, I'd like to place an order.`)} variant="outline" className="flex-1" target="_blank" rel="noopener noreferrer">
                <WhatsAppIcon className="size-5 text-whatsapp" /> WhatsApp
              </ButtonLink>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Trust strip under the hero — only promises the store makes (COD only when it's switched on). */
export function TrustStrip({ codEnabled }: { codEnabled: boolean }) {
  const items = [
    codEnabled && { icon: Banknote, text: "COD Available" },
    { icon: RefreshCw, text: "Replacement if Not Fresh" },
    { icon: Truck, text: "Same-Day Delivery" },
    { icon: Sun, text: "Fresh From Morning Mandi" },
  ].filter(Boolean) as { icon: typeof Banknote; text: string }[];
  return (
    <ul aria-label="Why order from us" className="container-page mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
      {items.map(({ icon: Icon, text }) => (
        <li key={text} className="flex min-h-11 items-center gap-2 rounded-xl border border-line bg-white px-3 py-2 text-[0.8125rem] font-semibold text-forest-900">
          <Icon className="size-4 shrink-0 text-leaf-600" aria-hidden /> {text}
        </li>
      ))}
    </ul>
  );
}

/** "Choose Sabzi → Choose Slot → Send on WhatsApp" (checkout wording when WhatsApp isn't set up). */
export function HowItWorks3({ whatsapp }: { whatsapp: boolean }) {
  const steps = [
    { title: "Choose Sabzi", text: "Browse by category, pick the pack size and tap Add." },
    { title: "Choose Slot", text: "Pick a delivery slot that suits you." },
    whatsapp ? { title: "Send on WhatsApp", text: "Your order goes to us on WhatsApp — we reply on WhatsApp to confirm it." } : { title: "Place your order", text: "Check out in a minute — we confirm and deliver." },
  ];
  return (
    <section aria-labelledby="how" className="container-page mt-12 md:mt-16">
      <SectionHeader id="how" title="How it works" />
      <ol className="grid gap-3 md:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className="flex gap-4 rounded-[var(--radius-card)] border border-line bg-white p-5 shadow-[var(--shadow-card)]">
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-forest-800 text-lg font-bold text-white">{i + 1}</span>
            <span>
              <h3 className="font-sans text-base font-semibold text-ink">{s.title}</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">{s.text}</p>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Where we deliver + charges, both from the delivery areas in Admin → Delivery (same as checkout). */
export function DeliveryCharges({ areas, defaultMinOrder }: { areas: DeliveryArea[]; defaultMinOrder: number }) {
  if (!areas.length) return null;
  const frees = areas.map((a) => a.freeAbove).filter((x): x is number => x !== null);
  const free = frees.length ? Math.min(...frees) : null;
  const fees = areas.map((a) => a.fee).filter((f) => f > 0);
  const feeText = fees.length ? (Math.min(...fees) === Math.max(...fees) ? formatINR(fees[0]!) : `${formatINR(Math.min(...fees))}–${formatINR(Math.max(...fees))} (area-wise)`) : "FREE";
  const minOrder = Math.min(...areas.map((a) => a.minOrder), ...(defaultMinOrder ? [defaultMinOrder] : []));
  const names = [...new Set(areas.map((a) => a.areaName))];
  return (
    <section aria-labelledby="charges" className="container-page mt-12 md:mt-16">
      <SectionHeader id="charges" title="Delivery areas & charges" href="/delivery-policy" linkLabel="full list" />
      <p className="mb-3 text-[0.9375rem] text-ink-soft">
        <b className="text-forest-900">We deliver to</b> {names.join(", ")} &amp; nearby.
      </p>
      <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-white">
        <table className="w-full text-[0.9375rem]">
          <caption className="sr-only">Delivery charges by order value</caption>
          <thead className="bg-sage-50">
            <tr>
              <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted">Order value</th>
              <th scope="col" className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted">Delivery fee</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {free !== null ? (
              <>
                <tr><th scope="row" className="px-4 py-3 text-left font-medium tabular-nums">{formatINR(0)} – {formatINR(free - 100)}</th><td className="px-4 py-3 text-right tabular-nums">{feeText}</td></tr>
                <tr><th scope="row" className="px-4 py-3 text-left font-medium tabular-nums">{formatINR(free)}+</th><td className="px-4 py-3 text-right font-bold text-leaf-600">FREE</td></tr>
              </>
            ) : (
              <tr><th scope="row" className="px-4 py-3 text-left font-medium">Any order</th><td className="px-4 py-3 text-right tabular-nums">{feeText}</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {minOrder > 0 ? <p className="mt-2 text-sm text-muted">Minimum order {formatINR(minOrder)}.</p> : null}
    </section>
  );
}

type Faq = { q: string; a: string };

/** The 6 home-page questions, answered from live settings — so they can't drift from Help and checkout. */
export function homeFaqs(opts: { areas: DeliveryArea[]; slots: SlotRule[]; defaultMinOrder: number; codEnabled: boolean; upi: boolean }): Faq[] {
  const names = [...new Set(opts.areas.map((a) => a.areaName))];
  const pins = [...new Set(opts.areas.map((a) => a.pincode))];
  const frees = opts.areas.map((a) => a.freeAbove).filter((x): x is number => x !== null);
  const minOrder = opts.areas.length ? Math.min(...opts.areas.map((a) => a.minOrder)) : opts.defaultMinOrder;
  const pay = [opts.codEnabled ? PAY_ON_DELIVERY.title.toLowerCase() : null, opts.upi ? "UPI to our UPI ID before delivery" : null].filter(Boolean).join(", or ");
  return [
    { q: "Which areas do you deliver to?", a: names.length ? `We deliver to ${names.join(", ")} (PIN ${pins.join(", ")}). Check your PIN above — the full list is on the Delivery policy page.` : "Check your PIN code above to see if we deliver to you." },
    { q: "Is there a minimum order?", a: `${minOrder ? `Yes, the minimum order is ${formatINR(minOrder)}.` : "No minimum order."}${frees.length ? ` Delivery is FREE on orders of ${formatINR(Math.min(...frees))} or more.` : ""}` },
    { q: "How fresh is the sabzi?", a: "We buy fresh from the mandi every morning and pack your order the same day. If anything isn't fresh, WhatsApp us a photo within 6 hours of delivery for a replacement or refund." },
    { q: "How can I pay?", a: pay ? `You can pay by ${pay}.` : "Payment options are shown at checkout." },
    { q: "What are the delivery slots?", a: opts.slots.length ? `${opts.slots.map((s) => `${s.label} ${formatSlotTime(s.startTime)}–${formatSlotTime(s.endTime)}`).join(", ")}. Each slot closes for orders before it starts — times are on the Delivery policy page.` : "Delivery slots are shown at checkout." },
    { q: "Do I get the full weight?", a: "Yes — full weight guaranteed. Size may vary slightly, as with all fresh produce." },
  ];
}

export function HomeFaq({ faqs }: { faqs: Faq[] }) {
  return (
    <section aria-labelledby="home-faq" className="container-page mt-12 md:mt-16">
      <SectionHeader id="home-faq" title="Common questions" href="/help" linkLabel="all FAQs" />
      <div className="divide-y divide-line overflow-hidden rounded-[var(--radius-card)] border border-line bg-white">
        {faqs.map((f) => (
          <details key={f.q} className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 font-semibold text-ink hover:bg-sage-50 [&::-webkit-details-marker]:hidden">
              <h3 className="font-sans text-[0.9875rem] font-semibold">{f.q}</h3>
              <BadgeCheck className="size-5 shrink-0 text-leaf-600 transition-transform group-open:rotate-12" aria-hidden />
            </summary>
            <p className="px-5 pb-5 text-[0.9375rem] leading-relaxed text-ink-soft">{f.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/** schema.org FAQPage for the same questions (rich results / local SEO). */
export function faqJsonLd(faqs: Faq[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  };
}
