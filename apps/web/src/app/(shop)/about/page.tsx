import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { storeConfig } from "@/config/store";
import Link from "next/link";
import { Banknote, CalendarClock, MapPin, MessageCircle, Search } from "lucide-react";
import { PAY_ON_DELIVERY } from "@freshbasket/shared";
import { getSettings } from "@/lib/settings";
import { InfoPage } from "@/components/info/info-page";
import { ButtonLink } from "@/components/ui/button";

export const metadata: Metadata = pageMetadata({
  title: `About Us — Fresh Vegetables Home Delivery in ${storeConfig.defaultCity} | ${storeConfig.siteName}`,
  absoluteTitle: true,
  description: `${storeConfig.siteName} is ${storeConfig.defaultCity}'s fresh sabzi shop: fresh from the mandi every morning, packed and delivered same-day to your home. Pay by cash or UPI on delivery.`,
  path: "/about",
});

// The owner's own description of how ordering works (developer brief P0-8 / P1-1) — no promises the site doesn't keep.
const STEPS = [
  { icon: Search, title: "Shop by category", body: "Browse vegetables by category or search. Every item shows its pack size and today's price." },
  { icon: CalendarClock, title: "Add to cart, choose your slot", body: "Pick the weight you want, add it to your cart and choose a delivery slot that suits you." },
  { icon: MessageCircle, title: "Send your order on WhatsApp", body: "Your order goes to us on WhatsApp — we confirm it within 10 minutes." },
  { icon: Banknote, title: "Pay when it arrives", body: `${PAY_ON_DELIVERY.short}.` },
];

export default async function AboutPage() {
  const s = await getSettings();
  return (
    <InfoPage eyebrow={`About ${s.storeName}`} title={`Hello from ${s.storeName}`} intro={s.tagline || undefined}>
      <div className="prose-policy">
        <p>
          {s.storeName} is {storeConfig.defaultCity}&apos;s fresh sabzi shop. We buy fresh from the mandi every morning,
          pack your order, and deliver it same-day to your home.
        </p>
        <p>
          {s.storeName} was started in {storeConfig.defaultCity} by Ram Autar. We saw people wasting an hour every day
          going to the mandi, so we started delivering the same fresh mandi sabzi to their homes.
        </p>
        <p>
          Ordered on the website while signed in? You can see those orders under{" "}
          <Link href="/account/orders" className="font-medium text-leaf-600 underline underline-offset-4 hover:text-forest-800">My Orders</Link>.
        </p>
      </div>

      <h2 className="mt-10 text-[1.375rem] font-semibold text-forest-900">How it works</h2>
      <ol className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {STEPS.map(({ icon: Icon, title, body }, i) => (
          <li key={title} className="rounded-[var(--radius-card)] border border-line bg-white p-5">
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-items-center rounded-full bg-lime-100 text-forest-700"><Icon className="size-5" aria-hidden /></span>
              <h3 className="text-lg font-semibold text-forest-900"><span className="sr-only">Step {i + 1}: </span>{title}</h3>
            </div>
            <p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-soft">{body}</p>
          </li>
        ))}
      </ol>

      <div className="prose-policy">
        <h2>Where we deliver</h2>
        <p>
          We deliver to a set list of PIN codes. Delivery fees and minimum order amounts depend on your area — see the{" "}
          <Link href="/delivery-policy" className="font-medium text-leaf-600 underline underline-offset-4 hover:text-forest-800">delivery policy</Link>{" "}
          for the current list, slot times and ordering cut-offs.
        </p>
        <h2>Questions?</h2>
        <p>
          Our <Link href="/help" className="font-medium text-leaf-600 underline underline-offset-4 hover:text-forest-800">help page</Link> answers
          the common ones. For anything else, including a question about an order, please{" "}
          <Link href="/contact" className="font-medium text-leaf-600 underline underline-offset-4 hover:text-forest-800">contact us</Link>.
        </p>
      </div>

      <div className="mt-10 flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] bg-forest-800 p-6 text-white">
        <MapPin className="size-5 text-lime-300" aria-hidden />
        <p className="flex-1 text-[0.9375rem]">Ready to fill your cart?</p>
        <ButtonLink href="/shop" variant="lime">Shop vegetables</ButtonLink>
      </div>
    </InfoPage>
  );
}
