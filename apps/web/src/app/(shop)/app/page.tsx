import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Leaf, ShoppingBasket, Smartphone } from "lucide-react";
import { pageMetadata } from "@/lib/seo";
import { storeConfig } from "@/config/store";
import { WhatsAppIcon } from "@/components/ui/whatsapp-icon";
import { AppInstallCta } from "@/components/pwa/app-install-cta";

/**
 * /app — target keyword "Online vegetable delivery app Faridabad" (owner's keyword plan, 11 Dec 2026).
 * The app is the website installed to the home screen (PWA): no Play Store / App Store listing is claimed.
 */
export const metadata: Metadata = pageMetadata({
  title: `Online Vegetable Delivery App in ${storeConfig.defaultCity} | ${storeConfig.siteName}`,
  absoluteTitle: true,
  description: `Install the ${storeConfig.siteName} app for online vegetable and fruit delivery in ${storeConfig.defaultCity}. Free, no Play Store download — add it to your home screen in one tap.`,
  path: "/app",
});

const STEPS = [
  { title: "Android (Chrome)", text: "Tap Install App below, or open the browser menu ⋮ and choose “Install app” / “Add to Home screen”." },
  { title: "iPhone & iPad (Safari)", text: "Tap the Share button, choose “Add to Home Screen”, then tap “Add”." },
  { title: "Computer (Chrome or Edge)", text: "Click Install App below, or the install icon at the right of the address bar." },
];

export default function AppPage() {
  return (
    <div className="container-page py-8 md:py-12">
      <section className="grid items-center gap-8 rounded-3xl bg-lime-50 p-6 ring-1 ring-lime-100 md:grid-cols-[1fr_auto] md:p-10">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-forest-700">{storeConfig.siteName} app</p>
          <h1 className="mt-2 text-[2rem] font-semibold leading-tight text-forest-900 md:text-5xl">Online Vegetable Delivery App in {storeConfig.defaultCity}</h1>
          <p className="mt-4 max-w-xl text-[1.0625rem] leading-relaxed text-ink-soft">
            {storeConfig.defaultCity} Ki Mandi, Ab Aapke Phone Mein! Install {storeConfig.siteName} on your home screen and shop fresh fruits &amp; vegetables in one tap — the same prices, packs and WhatsApp ordering as the website.
          </p>
          <AppInstallCta />
          <p className="mt-3 text-sm text-muted">Free to install. No Play Store download needed. Internet required to browse current prices and order.</p>
        </div>
        <Image src="/icons/icon-512.png" alt={`${storeConfig.siteName} app icon`} width={176} height={176} className="mx-auto size-36 rounded-[2rem] shadow-[var(--shadow-lift)] md:size-44" />
      </section>

      <section aria-labelledby="why-app" className="mt-10">
        <h2 id="why-app" className="text-2xl font-semibold text-forest-900">Why use the app</h2>
        <ul className="mt-4 grid gap-3 sm:grid-cols-3">
          {[
            { icon: <ShoppingBasket className="size-5" aria-hidden />, t: "One-tap access to your basket", d: "Opens straight to the shop from your home screen." },
            { icon: <Leaf className="size-5" aria-hidden />, t: "Fresh seasonal arrivals", d: <>See what&apos;s <Link className="font-medium text-forest-800 underline" href="/in-season">in season</Link> and today&apos;s <Link className="font-medium text-forest-800 underline" href="/deals">deals</Link>.</> },
            { icon: <WhatsAppIcon className="size-5" />, t: "Order easily on WhatsApp", d: <>Pay by cash or UPI on delivery. <Link className="font-medium text-forest-800 underline" href="/delivery-policy">Delivery areas &amp; slots</Link>.</> },
          ].map((b) => (
            <li key={b.t} className="rounded-2xl border border-line bg-white p-5">
              <span className="grid size-10 place-items-center rounded-full bg-lime-100 text-forest-800">{b.icon}</span>
              <h3 className="mt-3 font-sans text-base font-semibold text-ink">{b.t}</h3>
              <p className="mt-1 text-sm text-ink-soft">{b.d}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="how-install" className="mt-10">
        <h2 id="how-install" className="text-2xl font-semibold text-forest-900">How to install</h2>
        <ol className="mt-4 grid gap-3 sm:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.title} className="rounded-2xl border border-line bg-white p-5">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-forest-800"><span className="grid size-7 place-items-center rounded-full bg-forest-800 text-white">{i + 1}</span><Smartphone className="size-4" aria-hidden /> {s.title}</span>
              <p className="mt-2 text-sm text-ink-soft">{s.text}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
