export interface Order {
  id: string;
  status: "packed" | "shipped" | "delivered";
  carrier: string;
}

const ORDERS: Order[] = [
  { id: "A-1001", status: "delivered", carrier: "DHL" },
  { id: "A-1002", status: "shipped", carrier: "UPS" },
];

export async function findOrder(id: string): Promise<Order | null> {
  return ORDERS.find((order) => order.id === id) ?? null;
}
