import { describe, expect, it } from "vitest";
import { computeQuote, type PricedLineInput } from "../src/pricing";
import { isSlotBookable, istInstant } from "../src/slots";

// Spec §12 T01/T02 with the owner's provisional rules: min ₹99, fee below ₹199, free at ₹199 (inclusive, after discount).
const rule = { fee: 2500, freeAbove: 19900, minOrder: 9900 };
const basket = (paise: number): PricedLineInput[] => [
  { variantId: "v1", productName: "Tomato", variantLabel: "500 g", unitPrice: paise, quantity: 1, stock: 10, active: true },
];
const q = (paise: number) => computeQuote({ lines: basket(paise), coupon: null, couponCodeRequested: null, delivery: rule, deliveryRequired: true });

describe("T01 minimum order ₹99", () => {
  it("blocks ₹98 and accepts ₹99", () => {
    expect(q(9800).issues.some((i) => i.code === "BELOW_MIN_ORDER")).toBe(true);
    expect(q(9800).ok).toBe(false);
    expect(q(9900).ok).toBe(true);
  });
});

describe("T02 free delivery threshold ₹199 (inclusive)", () => {
  it("charges the area fee at ₹198 and nothing at ₹199 / ₹200", () => {
    expect(q(19800).deliveryFee).toBe(2500);
    expect(q(19800).total).toBe(19800 + 2500);
    expect(q(19900).deliveryFee).toBe(0);
    expect(q(20000).deliveryFee).toBe(0);
  });
});

describe("T05 slot cut-off (Asia/Kolkata)", () => {
  // Night slot 20:00–22:30, order by 19:00 → cutoff_minutes = 60.
  const night = { id: "night", label: "Night", startTime: "20:00", endTime: "22:30", cutoffMinutes: 60, capacity: 40, sortOrder: 4, active: true };
  it("is bookable until 7 PM IST and closed after", () => {
    const date = "2026-12-11";
    expect(isSlotBookable(night, date, istInstant(date, "18:59"), 0)).toBe(true);
    expect(isSlotBookable(night, date, istInstant(date, "19:00"), 0)).toBe(false);
    expect(isSlotBookable(night, date, istInstant(date, "19:01"), 0)).toBe(false);
  });
});
