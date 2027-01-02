Implement `streamAnswer` in `src/stream.ts` with the AI SDK.

- Stream the model's answer to the question, and call `onText` with each piece of text as it arrives.
- Return the full text, the input tokens, how many of the input tokens were read from the cache, and the reasoning tokens. Use 0 for a count that the provider does not report.
- When the model fails in the middle of the stream, reject with its error.
