import { describe, expect, it } from "vitest";
import { engagedEnough, installPath, installSteps, promoAllowedOn, quietMoment, snoozed, PROMO_SNOOZE_MS } from "@/lib/pwa/install-rules";
import { campaignSchema, isPushEndpoint, istDay, looksPersonal, safePushPath, subscribeSchema, withinSendWindow } from "@/lib/pwa/push-rules";

const UA = {
  androidChrome: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
  ipadAsMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  instagram: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 312.0",
  whatsapp: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36 WhatsApp/2.24",
  firefoxDesktop: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
};

describe("PWA install paths (PWA-01…06)", () => {
  it("native dialog only when the browser really offered it", () => {
    expect(installPath(UA.androidChrome, { standalone: false, canPrompt: true })).toBe("prompt");
    expect(installPath(UA.androidChrome, { standalone: false, canPrompt: false })).toBe("menu");
  });
  it("iPhone/iPad get Add to Home Screen steps, never a dead native button", () => {
    expect(installPath(UA.iphoneSafari, { standalone: false, canPrompt: false })).toBe("ios-safari");
    expect(installPath(UA.iphoneChrome, { standalone: false, canPrompt: false })).toBe("ios-other");
    expect(installPath(UA.ipadAsMac, { standalone: false, canPrompt: false, maxTouchPoints: 5 })).toBe("ios-safari");
    expect(installPath(UA.ipadAsMac, { standalone: false, canPrompt: false, maxTouchPoints: 0 })).toBe("menu");
    expect(installSteps("ios-safari").steps.join(" ")).toMatch(/Share.*Add to Home Screen.*Add/);
  });
  it("in-app browsers are told to open a real browser", () => {
    expect(installPath(UA.instagram, { standalone: false, canPrompt: false })).toBe("in-app");
    expect(installPath(UA.whatsapp, { standalone: false, canPrompt: true })).toBe("in-app");
    expect(installSteps("in-app").title).toMatch(/Open in your browser/);
  });
  it("installed app never promotes installing; desktop Firefox is told honestly", () => {
    expect(installPath(UA.androidChrome, { standalone: true, canPrompt: true })).toBe("installed");
    expect(installSteps("menu", UA.firefoxDesktop).title).toMatch(/isn’t available/);
  });
});

describe("install card timing rules (PWA-05, PWA-07)", () => {
  it("never on cart, order, checkout, sign-in, account or admin pages", () => {
    for (const p of ["/cart", "/order", "/checkout", "/login", "/account/orders", "/admin", "/pay/x", "/orders/123"]) expect(promoAllowedOn(p)).toBe(false);
    for (const p of ["/", "/shop", "/category/everyday", "/product/tomato", "/in-season", "/deals"]) expect(promoAllowedOn(p)).toBe(true);
    expect(promoAllowedOn("/help")).toBe(false);
  });
  it("7-day snooze, engagement gate and quiet moment", () => {
    const now = Date.now();
    expect(snoozed(now - 1000, now)).toBe(true);
    expect(snoozed(now - PROMO_SNOOZE_MS - 1, now)).toBe(false);
    expect(snoozed(null, now)).toBe(false);
    expect(engagedEnough(1, 9_000)).toBe(false);
    expect(engagedEnough(1, 10_000)).toBe(true);
    expect(engagedEnough(2, 0)).toBe(true);
    expect(quietMoment({ openDialogs: 1, typing: false, hidden: false })).toBe(false);
    expect(quietMoment({ openDialogs: 0, typing: true, hidden: false })).toBe(false);
    expect(quietMoment({ openDialogs: 0, typing: false, hidden: false })).toBe(true);
  });
});

describe("push security rules (PUSH-06, PUSH-08)", () => {
  const keys = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
  it("only real push services are accepted as endpoints (no SSRF)", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/QX")).toBe(true);
    expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isPushEndpoint("https://wns2-pn1p.notify.windows.com/w/?token=x")).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://evil.com/fcm.googleapis.com", "https://fcm.googleapis.com.evil.com/x", "https://127.0.0.1/x", "https://fcm.googleapis.com:8443/x", "not a url"]) expect(isPushEndpoint(bad)).toBe(false);
  });
  it("validates subscription bodies and categories (no 'orders' yet)", () => {
    expect(subscribeSchema.safeParse({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys, categories: ["offers"] }).success).toBe(true);
    expect(subscribeSchema.safeParse({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys, categories: ["orders"] }).success).toBe(false);
    expect(subscribeSchema.safeParse({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "x", auth: "y" }, categories: ["offers"] }).success).toBe(false);
  });
  it("notification links stay on this site", () => {
    expect(safePushPath("/shop")).toBe("/shop");
    for (const bad of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil", 42]) expect(safePushPath(bad)).toBe("/");
    expect(campaignSchema.safeParse({ mode: "test", category: "offers", title: "Fresh picks", body: "Browse today", url: "https://evil.com" }).success).toBe(false);
  });
  it("send window 7 AM–10 PM IST, one per IST day, generic lock-screen text", () => {
    expect(withinSendWindow(new Date("2026-12-11T01:29:00Z"))).toBe(false); // 6:59 IST
    expect(withinSendWindow(new Date("2026-12-11T01:30:00Z"))).toBe(true); // 7:00 IST
    expect(withinSendWindow(new Date("2026-12-11T16:29:00Z"))).toBe(true); // 21:59 IST
    expect(withinSendWindow(new Date("2026-12-11T16:30:00Z"))).toBe(false); // 22:00 IST
    expect(istDay(new Date("2026-12-10T19:00:00Z"))).toBe("2026-12-11"); // 00:30 IST next day
    expect(looksPersonal("Call 9891244561")).toBe(true);
    expect(looksPersonal("Delivering to 121006")).toBe(true);
    expect(looksPersonal("Fresh picks are here — browse today's vegetables")).toBe(false);
    expect(looksPersonal("Pay by cash or UPI on delivery")).toBe(false);
    expect(looksPersonal("Reply to ram@example.com")).toBe(true);
  });
});

describe("/app landing page", () => {
  it("is a page where the install card may appear", () => {
    expect(promoAllowedOn("/app")).toBe(true);
  });
});
