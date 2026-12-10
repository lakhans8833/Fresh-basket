import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { storeConfig } from "@/config/store";
import Link from "next/link";
import { getSettings, supportedPaymentMethods, whatsappPaymentMethods } from "@/lib/settings";
import { PAY_ON_DELIVERY } from "@freshbasket/shared";
import { InfoPage } from "@/components/info/info-page";
import { Grievance, policyDate } from "@/components/info/legal";
import { displayWhatsApp, supportWhatsApp } from "@/components/info/support-contacts";

export const metadata: Metadata = pageMetadata({
  title: `Returns & Replacement Help | ${storeConfig.siteName} ${storeConfig.defaultCity}`,
  absoluteTitle: true,
  description: `Read ${storeConfig.siteName} return and replacement information for fresh fruits and vegetables in ${storeConfig.defaultCity}. Contact us on WhatsApp for help with your order.`,
  path: "/returns",
});

const a = "font-medium text-leaf-600 underline underline-offset-4 hover:text-forest-800";

export default async function ReturnsPage() {
  const s = await getSettings();
  // Online-payment refund text appears only when online payment is actually switched on (Admin → Settings),
  // so this page never contradicts Help and checkout.
  const online = supportedPaymentMethods(s).some((m) => m === "razorpay" || m === "mock") || whatsappPaymentMethods(s).includes("razorpay_link");
  const upiUpfront = Boolean(s.upiId);
  const wa = supportWhatsApp(s);
  return (
    <InfoPage eyebrow="Policies" title="Returns & refunds" updated={policyDate(s)}
      intro="Fresh produce can't be resold once delivered, so instead of returns we put things right when something is wrong with your order.">
      <div className="prose-policy">
        <h2>1. What this policy covers</h2>
        <p>
          This policy applies to orders placed with {s.storeName}{s.legal.name ? ` (${s.legal.name})` : ""} through our website or app.
          Because vegetables are perishable, we don&apos;t accept returns of items in good condition, but we will offer a
          refund or replacement where items are missing, damaged, spoiled or not what you ordered.
        </p>

        <h2>2. Checking your delivery</h2>
        <ul>
          <li>Please check your items when they&apos;re delivered. If possible, point out any damaged or missing items to the delivery person at the door.</li>
          <li>
            <strong>WhatsApp us a photo within 6 hours of delivery</strong>{wa ? <> on <a href={`https://wa.me/${wa}`} className={a} target="_blank" rel="noopener noreferrer">{displayWhatsApp(wa)}</a></> : null}, with your order ID.
            We&apos;ll offer a replacement or refund the same day. Report within 6 hours of delivery for the fastest replacement.
          </li>
          <li>Can&apos;t use WhatsApp? Use our <Link href="/contact" className={a}>contact form</Link> instead.</li>
          <li>Natural variation in size, shape and colour, and small differences in weight that come with weighing fresh produce, are not considered defects.</li>
        </ul>

        <h2>3. How we resolve issues</h2>
        <p>
          If the photo shows damage or spoilage, we will offer a replacement on your next delivery OR a full refund for
          the affected items — your choice. We may ask you to keep or dispose of the affected items rather than return them.
        </p>

        <h2>4. Cancelled orders</h2>
        <ul>
          <li>You can cancel an order from your account until we start packing it.</li>
          {online || upiUpfront ? <li>If an order you&apos;ve already paid for is cancelled — by you, by us, or because a payment arrived after the order had expired — a full refund is issued.</li> : null}
          {online ? <li>Orders paid online that are not completed within the payment window are cancelled automatically and no money is taken.</li> : null}
          {s.codEnabled ? <li>Orders paid on delivery ({PAY_ON_DELIVERY.title.toLowerCase()}) cost nothing to cancel — nothing has been paid yet.</li> : null}
        </ul>

        <h2>5. How refunds are paid</h2>
        <ul>
          {online ? <li><strong>Online payments</strong>: refunds go back to the original payment method through our payment provider (Razorpay). Your bank may take a few working days to show the money after the refund is issued.</li> : null}
          {upiUpfront ? <li><strong>UPI paid before delivery</strong>: we send the refund back to the UPI account you paid from.</li> : null}
          {s.codEnabled ? <li><strong>{PAY_ON_DELIVERY.title}</strong>: if you paid by cash or UPI at the door and are owed a refund, we adjust it in your next order or send it to you by UPI within 24 hours — your choice.</li> : null}
          <li>Your order page shows <em>Refund pending</em> while a refund is being processed and <em>Refunded</em> once it has been issued.</li>
        </ul>

        <h2>6. Contact</h2>
        <p>
          For any question about a return or refund, please <Link href="/contact" className={a}>contact us</Link>.
        </p>
        <Grievance s={s} a={a} />
      </div>
    </InfoPage>
  );
}
