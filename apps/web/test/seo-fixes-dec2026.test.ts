import { describe, expect, it } from "vitest";
import { facetRedirectQuery, isNarrowedView, listingIndexing, normalisedFacets } from "@/lib/facets";
import { deliveryFacts, deliveryPhrase, homeDescription, rupees } from "@/lib/delivery-facts";
import { pageMetadata, withIndexing } from "@/lib/seo";
import { buildStoreJsonLd } from "@/lib/structured-data";

// Owner-approved provisional rules (spec §2): min ₹99, ₹10–₹25 below ₹199, free from ₹199.
const areas = [
  { fee: 1000, freeAbove: 19900, minOrder: 9900 },
  { fee: 2500, freeAbove: 19900, minOrder: 9900 },
];

describe("R06 facets — GSC example URLs", () => {
  it("normalises bucket order, repeats, unknown values and '+' decoded as a space", () => {
    // /category/leafy-greens?off=25+,10-25  ('+' arrives as a space)
    expect(normalisedFacets({ off: "25 ,10-25" }).off).toEqual(["10-25", "25+"]);
    // /category/exotic?price=lt20,60+,20-40&off=upto10
    expect(normalisedFacets({ price: "lt20,60 ,20-40,lt20,bogus" }).price).toEqual(["lt20", "20-40", "60+"]);
  });

  it("redirects only when the spelling differs from the canonical one, keeping other params", () => {
    expect(facetRedirectQuery({ price: "lt20,20-40", sort: "name" })).toBeNull();
    expect(facetRedirectQuery({ sort: "name" })).toBeNull();
    expect(facetRedirectQuery({ price: "40-60,lt20" })).toBe("price=lt20%2C40-60");
    expect(facetRedirectQuery({ price: "bogus", utm_source: "x" })).toBe("utm_source=x");
    expect(facetRedirectQuery({ off: "25 ,10-25" })).toBe("off=10-25%2C25%2B");
  });

  it("sort-only views stay indexable (canonical → clean page); narrowing filters and empty listings are noindex", () => {
    expect(listingIndexing({})).toBe("index");
    expect(listingIndexing({ sort: "price_asc" })).toBe("index");
    expect(listingIndexing({ price: "lt20" })).toBe("noindex");
    expect(listingIndexing({ q: "palak" })).toBe("noindex");
    expect(listingIndexing({ inStock: "1" })).toBe("noindex");
    expect(listingIndexing({}, { productCount: 0 })).toBe("noindex"); // /category/baby-vegetables
    expect(isNarrowedView({ seasonal: "1" }, { seasonalIsPage: true })).toBe(false);
  });

  it("noindex views carry no canonical (no contradictory signals); indexable views keep their self canonical", () => {
    const meta = pageMetadata({ title: "Everyday", description: "d", path: "/category/everyday" });
    expect(withIndexing(meta, "index").alternates?.canonical).toBe("/category/everyday");
    const off = withIndexing(meta, "noindex");
    expect(off.alternates).toBeUndefined();
    expect(off.robots).toEqual({ index: false, follow: true });
  });
});

describe("B01 delivery facts for SEO copy come from the delivery areas", () => {
  it("states minimum, fee range and the free threshold only when every area agrees", () => {
    const f = deliveryFacts(areas, 9900);
    expect(f).toEqual({ minOrder: 9900, freeAbove: 19900, feeMin: 1000, feeMax: 2500 });
    expect(deliveryPhrase(f)).toBe("Min order ₹99, free delivery on ₹199+ orders");
    expect(deliveryPhrase(f, { fees: true })).toBe("Min order ₹99, charges ₹10–₹25 below ₹199, free delivery on ₹199+ orders");
  });

  it("never claims free delivery when areas have different thresholds (e.g. the ₹499 placeholder row)", () => {
    const f = deliveryFacts([...areas, { fee: 2500, freeAbove: 49900, minOrder: 9900 }], 9900);
    expect(f?.freeAbove).toBeNull();
    expect(deliveryPhrase(f)).toBe("Min order ₹99");
  });

  it("says nothing when there is no data", () => {
    expect(deliveryPhrase(deliveryFacts([], 9900))).toBe("");
    expect(rupees(1950)).toBe("₹19.50");
  });
});

describe("store JSON-LD", () => {
  it("names the founder and never publishes an address that wasn't entered", () => {
    const ld = buildStoreJsonLd(
      { storeName: "Rams Fresh Basket", logoUrl: null, supportEmail: null, address: null, social: { instagram: null, facebook: null, youtube: null, x: null } },
      { siteUrl: "https://ramsfreshbasket.com", city: "Faridabad", state: "Haryana", areas: [] },
    );
    const store = (ld["@graph"] as Record<string, unknown>[])[1]!;
    expect(store.founder).toEqual({ "@type": "Person", name: "Ram Autar" });
    expect(store.address).toBeUndefined();
  });
});

describe("R05 www → apex", () => {
  const req = (method: string, headers: Record<string, string>, url: string) => ({ method, headers: new Headers(headers), nextUrl: new URL(url) });
  it("redirects www (Host or X-Forwarded-Host) in one hop with path and query", async () => {
    const { wwwRedirectTarget } = await import("@/proxy");
    expect(wwwRedirectTarget(req("GET", { host: "www.ramsfreshbasket.com" }, "https://www.ramsfreshbasket.com/help?x=1") as never)).toBe("https://ramsfreshbasket.com/help?x=1");
    expect(wwwRedirectTarget(req("GET", { host: "localhost:3000", "x-forwarded-host": "www.ramsfreshbasket.com" }, "http://localhost:3000/product/tomato") as never)).toBe("https://ramsfreshbasket.com/product/tomato");
    expect(wwwRedirectTarget(req("GET", { host: "ramsfreshbasket.com" }, "https://ramsfreshbasket.com/") as never)).toBeNull();
    expect(wwwRedirectTarget(req("POST", { host: "www.ramsfreshbasket.com" }, "https://www.ramsfreshbasket.com/api/webhooks/x") as never)).toBeNull();
  });
});

describe("§14 home meta description", () => {
  const o = { site: "Rams Fresh Basket", city: "Faridabad", codEnabled: true };
  it("matches the spec's replacement text exactly (153 characters) once the delivery data is fixed", () => {
    const d = homeDescription(deliveryFacts(areas, 9900), o);
    expect(d).toBe("Order fresh fruits and vegetables from Rams Fresh Basket in Faridabad. Min order ₹99, free delivery on ₹199+ orders, and cash or UPI payment on delivery.");
    expect(d.length).toBe(153);
    expect(d).not.toMatch(/free home delivery/i);
  });
  it("reads well while the live data still has mixed thresholds (₹199 and ₹499 rows)", () => {
    const mixed = deliveryFacts([...areas, { fee: 2500, freeAbove: 49900, minOrder: 9900 }], 9900);
    expect(homeDescription(mixed, o)).toBe("Order fresh fruits and vegetables from Rams Fresh Basket in Faridabad. Min order ₹99. Cash or UPI payment on delivery.");
  });
  it("never claims anything it can't read", () => {
    expect(homeDescription(null, { ...o, codEnabled: false })).toBe("Order fresh fruits and vegetables from Rams Fresh Basket in Faridabad.");
  });
});

describe("soft-404 fix: slug list is fetched over loopback first", () => {
  it("tries SLUG_ORIGIN, then 127.0.0.1:PORT, then the public origin", async () => {
    const { slugOrigins } = await import("@/proxy");
    expect(slugOrigins("https://ramsfreshbasket.com", { PORT: "3000" })).toEqual(["http://127.0.0.1:3000", "https://ramsfreshbasket.com"]);
    expect(slugOrigins("https://ramsfreshbasket.com", { SLUG_ORIGIN: "http://10.0.0.5:3000", NODE_ENV: "production" })).toEqual(["http://10.0.0.5:3000", "http://127.0.0.1:3000", "https://ramsfreshbasket.com"]);
    expect(slugOrigins("http://localhost:3000", {})).toEqual(["http://localhost:3000"]);
  });
});
