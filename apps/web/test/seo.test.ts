import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clip, pageMetadata } from "@/lib/seo";

describe("pageMetadata", () => {
  it("sets canonical, og:url and the full Open Graph set (site name survives the shallow merge)", () => {
    const m = pageMetadata({ title: "About Us", description: "d", path: "/about" });
    expect(m.alternates?.canonical).toBe("/about");
    expect(m.openGraph).toMatchObject({ siteName: "Rams Fresh Basket", type: "website", locale: "en_IN", url: "/about", title: "About Us | Rams Fresh Basket" });
    expect(m.title).toBe("About Us");
  });

  it("absolute titles are not suffixed", () => {
    const m = pageMetadata({ title: "Home", absoluteTitle: true, description: "d", path: "/" });
    expect(m.title).toEqual({ absolute: "Home" });
    expect((m.openGraph as { title: string }).title).toBe("Home");
  });
});

describe("clip", () => {
  it("keeps short text and cuts long text at a word boundary", () => {
    expect(clip("short text")).toBe("short text");
    const out = clip("word ".repeat(60), 160);
    expect(out.length).toBeLessThanOrEqual(160);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("storeConfig.siteUrl", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("never uses a *.vercel.app address in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://fresh-basket-veg.vercel.app");
    const { storeConfig } = await import("@/config/store");
    expect(storeConfig.siteUrl).toBe("https://ramsfreshbasket.com");
  });

  it("defaults to the brand domain in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    const { storeConfig } = await import("@/config/store");
    expect(storeConfig.siteUrl).toBe("https://ramsfreshbasket.com");
  });
});
