import type { LanguageModel } from "ai";

export interface StreamedAnswer {
  text: string;
  inputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
}

export async function streamAnswer(
  model: LanguageModel,
  question: string,
  onText: (piece: string) => void,
): Promise<StreamedAnswer> {
  throw new Error("not implemented");
}
