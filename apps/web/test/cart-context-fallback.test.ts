/**
 * Production error (6 Nov 2026, once, "/"): "useCart must be used inside CartProvider" thrown during SSR from
 * a header component. Not reproducible locally (root layout always wraps the site in CartProvider). Hardening:
 * outside a provider useCart returns an empty, not-yet-loaded cart and logs the cause, instead of failing the render.
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { CartProvider, useCart } from "@/components/cart/cart-context";

function Badge() {
  const cart = useCart();
  return createElement("span", null, `items:${cart.count} hydrated:${String(cart.hydrated)} add:${String(cart.add({ variantId: "v", productName: "x", productSlug: "x", variantLabel: "1 kg", imageUrl: null, priceHint: 100 }))}`);
}

describe("useCart outside CartProvider", () => {
  it("renders an empty, not-loaded cart (no crash) and logs why", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const html = renderToString(createElement(Badge));
    expect(html).toContain("items:0 hydrated:false add:false");
    expect(err.mock.calls.some((c) => String(c[0]).includes("useCart used outside CartProvider"))).toBe(true);
    err.mockRestore();
  });

  it("inside the provider nothing changes", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const html = renderToString(createElement(CartProvider, null, createElement(Badge)));
    expect(html).toContain("items:");
    expect(err.mock.calls.some((c) => String(c[0]).includes("useCart used outside CartProvider"))).toBe(false);
    err.mockRestore();
  });
});
