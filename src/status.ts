/** The HTTP statuses that decide whether a request is made again, and whether any other could succeed. */
export const STATUS = {
  badRequest: 400,
  unauthorized: 401,
  paymentRequired: 402,
  forbidden: 403,
  notFound: 404,
  timeout: 408,
  conflict: 409,
  tooLarge: 413,
  tooManyRequests: 429,
  serverError: 500,
} as const;
