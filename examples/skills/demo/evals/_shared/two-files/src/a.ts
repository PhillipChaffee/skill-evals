/** Turns a price in cents into text. */
export const priceText = (cents: number): string =>
  `$${(cents / 100).toFixed(1)}`;
