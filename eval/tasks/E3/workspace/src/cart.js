import { priceFormatter } from "./format.js";

export function cartLabel(amount) {
  return priceFormatter(amount);
}
