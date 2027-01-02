Implement `extractInvoice` in `src/invoice.ts` with the AI SDK.

- Ask the model for the invoice in `text` as structured output that follows `invoiceSchema`, and return it.
- Return `null` when the model's reply does not fit the schema.
- Let every other error, such as a failed request, reach the caller.
