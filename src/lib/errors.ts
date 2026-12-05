// Typed request error helpers for consistent API error responses.
export type RequestErrorCode =
  | "INVALID_URL"
  | "INVALID_HEADER"
  | "BLOCKED"
  | "TIMEOUT"
  | "ABORTED"
  | "NETWORK"
  | "TOO_MANY_REDIRECTS";

/** An expected, user-facing failure while preparing or sending a request. */
export class RequestError extends Error {
  readonly code: RequestErrorCode;
  constructor(code: RequestErrorCode, message: string) {
    super(message);
    this.name = "RequestError";
    this.code = code;
  }
}
