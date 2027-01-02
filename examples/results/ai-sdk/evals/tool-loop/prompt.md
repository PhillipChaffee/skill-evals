Implement `answer` in `src/support.ts` with the AI SDK.

- Send `SYSTEM` as the system prompt and the question as the user's message.
- Give the model one tool, `getOrder`, which takes `{ orderId }` and returns what `findOrder` finds.
- Let the model use the tool and carry on, for 5 steps at most.
- Return the model's final text.
