"use client";

import { CheckCircle2, Download, Smartphone } from "lucide-react";
import { openInstallCard, usePwaInstall } from "@/components/layout/install-app";

/** Button on /app: opens the same install card as everywhere else (native dialog or the right steps). */
export function AppInstallCta() {
  const pwa = usePwaInstall();
  if (pwa.ready && pwa.installed) {
    return <p className="mt-6 inline-flex items-center gap-2 font-semibold text-leaf-600"><CheckCircle2 className="size-5" aria-hidden /> The app is installed on this device.</p>;
  }
  const native = pwa.path === "prompt";
  return (
    <button type="button" onClick={openInstallCard} className="mt-6 inline-flex h-12 items-center gap-2 rounded-full bg-forest-800 px-6 text-base font-semibold text-white hover:bg-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-800">
      {native ? <Download className="size-5" aria-hidden /> : <Smartphone className="size-5" aria-hidden />}
      {native ? "Install App" : "How to Install"}
    </button>
  );
}
