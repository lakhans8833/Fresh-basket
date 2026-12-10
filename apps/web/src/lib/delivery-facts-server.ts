import "server-only";
import { getDefaultMinOrder, listActiveDeliveryAreas } from "./delivery";
import { deliveryFacts, type DeliveryFacts } from "./delivery-facts";

/** Live delivery facts for metadata; null when the database can't be read (copy then states no numbers). */
export async function loadDeliveryFacts(): Promise<DeliveryFacts | null> {
  try {
    const [areas, min] = await Promise.all([listActiveDeliveryAreas(), getDefaultMinOrder()]);
    return deliveryFacts(areas, min);
  } catch (e) {
    console.error("[delivery-facts]", e);
    return null;
  }
}
