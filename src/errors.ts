export interface ErrorBody {
  error: { code: string; message: string };
}

/** An expected failure whose code and message are safe to show to clients. */
export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function errorBody(code: string, message: string): ErrorBody {
  return { error: { code, message } };
}
