import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getSettings, supportedPaymentMethods } from "@/lib/settings";
import { CheckoutView } from "@/components/cart/checkout-view";
import { resolveWhatsAppNumber } from "@/config/store";

export const metadata: Metadata = { title: "Checkout" };

export default async function CheckoutPage() {
  // B06: when WhatsApp ordering is set up it is the ONLY way to order (no sign-in, pay on delivery), so the
  // old account checkout sends shoppers to the WhatsApp order form. The cart lives in the browser, so it is
  // kept; /order re-quotes prices, delivery fee, minimum order and slot cut-offs on the server.
  // Without a WhatsApp number the account checkout stays available, so the shop can still take orders.
  const settings = await getSettings();
  if (resolveWhatsAppNumber(settings.whatsapp)) redirect("/order");
  const session = await getSession();
  if (!session) redirect("/login?next=/checkout");
  const methods = supportedPaymentMethods(settings);
  return <CheckoutView paymentMethods={methods} />;
}
