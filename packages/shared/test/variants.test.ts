import { describe, expect, it } from "vitest";
import { defaultVariant, listedPercentOff } from "../src/variants";

// Ginger-style product: the 500 g pack (shown first) is 20% off, the 1 kg pack 27% off.
const ginger = [
  { label: "250 g", price: 2000, mrp: 2200, stock: 10 },
  { label: "500 g", price: 4000, mrp: 5000, stock: 10 },
  { label: "1 kg", price: 7300, mrp: 10000, stock: 10 },
];

describe("listedPercentOff — one discount for Shop, Deals and the product page", () => {
  it("uses the pack shown first (500 g), not the biggest saving", () => {
    expect(defaultVariant(ginger)?.label).toBe("500 g");
    expect(listedPercentOff(ginger)).toBe(20);
  });
  it("is 0 when the shown pack is not below MRP", () => {
    expect(listedPercentOff([{ label: "500 g", price: 4000, mrp: 4000, stock: 5 }, { label: "1 kg", price: 7000, mrp: 9000, stock: 5 }])).toBe(0);
  });
  it("follows the next in-stock pack when 500 g is sold out", () => {
    expect(listedPercentOff([{ label: "500 g", price: 4000, mrp: 5000, stock: 0 }, { label: "1 kg", price: 7500, mrp: 10000, stock: 3 }])).toBe(25);
  });
});
