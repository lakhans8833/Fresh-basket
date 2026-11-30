import "server-only";
import { CACHE_TAGS, cached } from "./cache";
import { addDays, effectiveMinOrder, isSlotBookable, istDateString, stateForPincode, type DeliveryArea, type SlotOption, type SlotRule } from "@freshbasket/shared";
import { storeConfig } from "@/config/store";
import { col, lockDoc, type Tx } from "./db";
import type { DeliveryAreaDoc, DeliverySlotDoc } from "./schema";

type AreaRow = { id: string; pincode: string; area_name: string; city: string; fee: number; free_above: number | null; min_order: number; active: boolean; store_min_order?: number | null };
/** With `store_min_order` (public queries), minOrder is the EFFECTIVE minimum customers must reach. */
/** "faridabad" / "sector 4" typed all in lowercase → "Faridabad" / "Sector 4". Names with any capital letter are kept as typed (e.g. "NIT 5"). */
export const tidyPlaceName = (s: string) => (s === s.toLowerCase() ? s.replace(/(^|[\s\-/(])(\p{Ll})/gu, (_, sep: string, c: string) => sep + c.toUpperCase()) : s);
export const toArea = (r: AreaRow): DeliveryArea => ({
  id: r.id, pincode: r.pincode, areaName: tidyPlaceName(r.area_name), city: tidyPlaceName(r.city), fee: r.fee, freeAbove: r.free_above,
  minOrder: r.store_min_order === undefined ? r.min_order : effectiveMinOrder(r.min_order, r.store_min_order),
  areaMinOrder: r.min_order, active: r.active,
});
const areaRow = (d: DeliveryAreaDoc, storeMin?: number | null): AreaRow => {
  const { _id, ...rest } = d;
  return storeMin === undefined ? { id: _id, ...rest } : { id: _id, ...rest, store_min_order: storeMin };
};
const so = (t?: Tx) => (t ? { session: t.session } : undefined);

export async function getArea(pincode: string, t?: Tx): Promise<DeliveryArea | null> {
  const d = await (await col("delivery_areas")).findOne({ pincode, active: true }, so(t));
  return d ? toArea(areaRow(d, await getDefaultMinOrder(t))) : null;
}

type SlotRow = { id: string; label: string; start_time: string; end_time: string; cutoff_minutes: number; capacity: number; active: boolean };
export const toSlotRule = (r: SlotRow): SlotRule => ({
  id: r.id, label: r.label, startTime: r.start_time.slice(0, 5), endTime: r.end_time.slice(0, 5),
  cutoffMinutes: r.cutoff_minutes, capacity: r.capacity, active: r.active,
});
export const slotRow = (d: DeliverySlotDoc): SlotRow => ({ id: d._id, label: d.label, start_time: d.start_time, end_time: d.end_time, cutoff_minutes: d.cutoff_minutes, capacity: d.capacity, active: d.active });

async function activeSlots(): Promise<SlotRule[]> {
  return (await (await col("delivery_slots")).find({ active: true }).sort({ sort_order: 1, start_time: 1 }).toArray()).map(slotRow).map(toSlotRule);
}

export async function getSlotOptions(daysAhead: number, now = new Date()): Promise<SlotOption[]> {
  const slots = await activeSlots();
  const today = istDateString(now);
  const dates = Array.from({ length: daysAhead }, (_, i) => addDays(today, i));
  const counts = await (await col("orders"))
    .aggregate<{ _id: { d: string; s: string | null }; n: number }>([
      { $match: { status: { $ne: "cancelled" }, delivery_date: { $gte: dates[0], $lte: dates[dates.length - 1] } } },
      { $group: { _id: { d: "$delivery_date", s: "$slot_id" }, n: { $sum: 1 } } },
    ])
    .toArray();
  const booked = new Map(counts.map((c) => [`${c._id.d}|${c._id.s}`, c.n]));
  return dates.flatMap((date) =>
    slots.map((s) => ({
      slotId: s.id, date, label: s.label, startTime: s.startTime, endTime: s.endTime,
      available: isSlotBookable(s, date, now, booked.get(`${date}|${s.id}`) ?? 0),
    })),
  );
}

/** Lock the slot and check it's still bookable for the date (serialises capacity checks). */
export async function lockAndCheckSlot(t: Tx, slotId: string, date: string, now = new Date()) {
  const slots = await col("delivery_slots");
  if (!(await slots.findOne({ _id: slotId }, so(t)))) return { ok: false as const, reason: "This delivery slot is no longer offered." };
  await lockDoc(t, "delivery_slots", slotId);
  const d = (await slots.findOne({ _id: slotId }, so(t)))!;
  const rule = toSlotRule(slotRow(d));
  const n = await (await col("orders")).countDocuments({ slot_id: slotId, delivery_date: date, status: { $ne: "cancelled" } }, so(t));
  if (!isSlotBookable(rule, date, now, n)) {
    return { ok: false as const, reason: "That delivery slot is full or closed. Please pick another." };
  }
  return { ok: true as const, rule };
}

export async function getDefaultMinOrder(t?: Tx) {
  const s = await (await col("store_settings")).findOne({ _id: "store" }, { ...so(t), projection: { default_min_order: 1 } });
  return s?.default_min_order ?? 0;
}

/** Active delivery areas, for the public delivery policy page. */
export async function listActiveDeliveryAreas(): Promise<DeliveryArea[]> {
  const min = await getDefaultMinOrder();
  return (await (await col("delivery_areas")).find({ active: true }).sort({ city: 1, area_name: 1, pincode: 1 }).toArray()).map((d) => toArea(areaRow(d, min)));
}

/** Active delivery slot rules, for the public delivery policy page. */
export async function listActiveSlots(): Promise<SlotRule[]> {
  return activeSlots();
}

/**
 * The free-delivery amount when every active delivery area uses the same one (so the cart can show
 * "Add ₹X more for FREE delivery" before a PIN code is chosen). null when areas differ or none has it.
 * Cached with the catalogue (Admin → Delivery saves drop it).
 */
export const commonFreeAbove = cached("common-free-above-v1", [CACHE_TAGS.catalog], 300, async (): Promise<number | null> => {
  const values = await (await col("delivery_areas")).distinct("free_above", { active: true });
  return values.length === 1 && values[0] !== null && values[0] !== undefined ? (values[0] as number) : null;
});

/**
 * Delivery areas that don't match the store's own service area (NEXT_PUBLIC_DEFAULT_STATE /
 * NEXT_PUBLIC_SERVICE_AREA, e.g. "Faridabad & nearby areas" in Haryana): the PIN code belongs to
 * another state, or the typed city doesn't match the PIN's state. Only FLAGGED for the owner —
 * nothing is disabled or deleted automatically.
 */
export function serviceAreaMismatches(areas: { id: string; pincode: string; areaName: string; city: string; active: boolean }[]) {
  const home = storeConfig.defaultState;
  return areas
    .filter((a) => a.active)
    .map((a) => ({ ...a, pinState: stateForPincode(a.pincode) }))
    .filter((a) => a.pinState !== null && a.pinState.toLowerCase() !== home.toLowerCase())
    .map((a) => ({ id: a.id, pincode: a.pincode, areaName: a.areaName, city: a.city, pinState: a.pinState!, storeState: home, serviceArea: storeConfig.serviceArea }));
}
