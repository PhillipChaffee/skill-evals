import type { LanguageModel } from "ai";
import { z } from "zod";

export const invoiceSchema = z.object({
  number: z.string(),
  total: z.number(),
  currency: z.enum(["EUR", "GBP", "USD"]),
});

export type Invoice = z.infer<typeof invoiceSchema>;

export async function extractInvoice(
  model: LanguageModel,
  text: string,
): Promise<Invoice | null> {
  throw new Error("not implemented");
}
