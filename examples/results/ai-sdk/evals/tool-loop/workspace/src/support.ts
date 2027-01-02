import type { LanguageModel } from "ai";
import { findOrder } from "./orders.ts";

export const SYSTEM =
  "You answer questions about orders. Look an order up before you answer.";

export async function answer(
  model: LanguageModel,
  question: string,
): Promise<string> {
  throw new Error("not implemented");
}
