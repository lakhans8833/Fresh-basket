import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { storeConfig } from "@/config/store";
import Link from "next/link";
import { Clock, Mail, MapPin, MessageCircle, Phone } from "lucide-react";
import { getSettings } from "@/lib/settings";
import { displayWhatsApp, supportWhatsApp } from "@/components/info/support-contacts";
import { getSession } from "@/lib/auth";
import { InfoPage } from "@/components/info/info-page";
import { ContactForm } from "@/components/info/contact-form";

// Contact details in the description come from Admin → Settings → Customer support (never typed in here).
export async function generateMetadata(): Promise<Metadata> {
  const s = await getSettings().catch(() => null);
  const wa = s ? supportWhatsApp(s) : null;
  const reach = [wa ? `WhatsApp ${displayWhatsApp(wa)}` : null, s?.supportEmail ? `email ${s.supportEmail}` : null].filter(Boolean).join(" or ");
  return pageMetadata({
    title: `Contact ${storeConfig.siteName} | ${storeConfig.defaultCity} Delivery Support`,
    absoluteTitle: true,
    description: `Contact ${storeConfig.siteName} for fruit and vegetable delivery in ${storeConfig.defaultCity}.${reach ? ` ${reach.charAt(0).toUpperCase()}${reach.slice(1)}` : ""}${s?.supportHours ? `${reach ? "," : ""} ${s.supportHours}` : ""}${reach || s?.supportHours ? "." : ""}`,
    path: "/contact",
  });
}

export default async function ContactPage({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const [s, session, sp] = await Promise.all([getSettings(), getSession(), searchParams]);
  const p = session?.profile;
  const wa = supportWhatsApp(s);
  const phone = s.supportPhone?.replace(/[^\d+]/g, "") || null;
  // Shown at the top, before the form (owner's brief P1-1). Only real details from Admin → Settings →
  // Customer support are shown — nothing is made up; an empty one is simply left out.
  const details = [
    phone && { icon: Phone, label: "Call", value: s.supportPhone!, href: `tel:${phone.startsWith("+") ? phone : `+91${phone.slice(-10)}`}` },
    wa && { icon: MessageCircle, label: "WhatsApp", value: displayWhatsApp(wa), href: `https://wa.me/${wa}`, external: true, cta: "Chat Now" },
    { icon: Clock, label: "Support", value: s.supportHours || "7 AM – 10 PM, 7 days" },
    s.address && { icon: MapPin, label: "Shop address", value: /faridabad/i.test(s.address) ? s.address : `${s.address}, ${storeConfig.defaultCity}` },
    s.supportEmail && { icon: Mail, label: "Email (non-urgent)", value: s.supportEmail, href: `mailto:${s.supportEmail}` },
  ].filter(Boolean) as { icon: typeof Phone; label: string; value: string; href?: string; external?: boolean; cta?: string }[];

  return (
    <InfoPage
      wide
      eyebrow="Contact"
      title="We're here to help"
      intro={<>Send us a message about an order, a delivery or anything else. Many questions are already answered on our <Link href="/help" className="font-medium text-leaf-600 underline underline-offset-4 hover:text-forest-800">help page</Link>.</>}
    >
      <ul aria-label="Ways to reach us" className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {details.map(({ icon: Icon, label, value, href, external, cta }) => (
          <li key={label} className="flex gap-3 rounded-[var(--radius-card)] border border-line bg-white p-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-lime-100 text-forest-800"><Icon className="size-5" aria-hidden /></span>
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
              {href ? (
                <a href={href} className="break-words font-semibold text-ink hover:text-leaf-600" {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{value}</a>
              ) : (
                <p className="whitespace-pre-line break-words font-medium text-ink">{value}</p>
              )}
              {cta && href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-11 items-center rounded-lg bg-whatsapp px-4 text-sm font-semibold text-white">{cta}</a>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_20rem] lg:items-start lg:gap-10">
        <section aria-labelledby="form-heading" className="rounded-[var(--radius-card)] border border-line bg-white p-5 sm:p-7">
          <h2 id="form-heading" className="text-2xl font-semibold text-forest-900">Send a message</h2>
          <p className="mt-1 text-sm text-muted">We reply within 2 hours, 7 AM – 10 PM. Fields marked optional can be left blank.</p>
          <ContactForm
            initial={{ name: p?.fullName ?? "", email: p?.email ?? "", phone: p?.phone ?? "", orderNumber: (sp.order ?? "").slice(0, 40) }}
          />
        </section>

        <aside aria-labelledby="details-heading" className="rounded-[var(--radius-card)] border border-line bg-sage-50 p-5 sm:p-6">
          <h2 id="details-heading" className="font-sans text-sm font-semibold uppercase tracking-[0.1em] text-muted">Quick answers</h2>
          <p className="mt-3 text-[0.9375rem] text-ink-soft">
            <Link href="/help" className="font-medium text-leaf-600 underline underline-offset-4 hover:text-forest-800">Check FAQ</Link> — 80% answers are there.
          </p>
          {wa ? <p className="mt-3 text-[0.9375rem] text-ink-soft">Urgent quality issue? WhatsApp us a photo — it&apos;s the fastest way.</p> : null}
          {session ? (
            <p className="mt-5 border-t border-line pt-4 text-sm text-muted">
              Asking about an order? Your order numbers are listed in <Link href="/account/orders" className="font-medium text-leaf-600 hover:text-forest-800">your orders</Link>.
            </p>
          ) : null}
        </aside>
      </div>
    </InfoPage>
  );
}
