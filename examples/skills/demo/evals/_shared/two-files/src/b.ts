/** Says how many items a cart holds. */
export const cartText = (items: number): string =>
  items === 1 ? "1 item" : `${items} items`;
