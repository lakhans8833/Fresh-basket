import { CartBar } from "@/components/layout/cart-bar";
import { getSettings, supportedPaymentMethods } from "@/lib/settings";
import { listCategories } from "@/lib/catalog";
import { env } from "@/lib/env";
import { resolveWhatsAppNumber, storeConfig } from "@/config/store";
import { SiteHeader, TopBar } from "@/components/layout/site-header";
import { SiteFooter } from "@/components/layout/site-footer";
import { MobileTabBar } from "@/components/layout/mobile-tab-bar";
import { WhatsAppFloat } from "@/components/layout/whatsapp-float";
import { InstallPromo } from "@/components/pwa/install-promo";
import { NotifyCenter } from "@/components/pwa/notify-center";
import { vapidPublicKey } from "@/lib/push";

export default async function ShopLayout({ children }: { children: React.ReactNode }) {
  const [settings, categories] = await Promise.all([
    getSettings(),
    listCategories().catch((e) => {
      console.error("[layout] categories unavailable — see /api/health", e);
      return [];
    }),
  ]);
  const whatsapp = resolveWhatsAppNumber(settings.whatsapp);
  const pushKey = vapidPublicKey();
  const devNotes = [
    env.auth.mode === "dev" && "development login",
    env.payments.online === "mock" && "test payments (no real money)",
  ].filter(Boolean);
  return (
    <div className="flex min-h-dvh flex-col bg-ivory pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0 print:bg-white print:pb-0">
      {devNotes.length ? (
        <div className="bg-[#fdf6e7] px-4 py-1 text-center text-xs font-medium text-[#7a5212] print:hidden">
          Development mode: {devNotes.join(" · ")} · sample catalogue data
        </div>
      ) : null}
      <TopBar announcement={settings.announcement} serviceArea={storeConfig.serviceArea} />
      <SiteHeader settings={settings} serviceArea={storeConfig.serviceArea} whatsappEnabled={Boolean(whatsapp)} />
      <main id="main" tabIndex={-1} className="flex-1 focus:outline-none">
        {children}
      </main>
      <SiteFooter
        settings={settings}
        categories={categories}
        paymentMethods={supportedPaymentMethods(settings)}
        serviceArea={storeConfig.serviceArea}
        pushEnabled={Boolean(pushKey)}
      />
      {/* PWA: one install card + notification opt-in (client-only, renders nothing until needed — no layout shift). */}
      <InstallPromo />
      <NotifyCenter publicKey={pushKey} />
      {whatsapp ? <WhatsAppFloat number={whatsapp} storeName={settings.storeName} /> : null}
      <CartBar />
      <MobileTabBar />
    </div>
  );
}
