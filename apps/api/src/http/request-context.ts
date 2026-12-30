import { randomUUID } from "node:crypto";

/**
 * Characters a client is allowed to use for its own correlation id.
 *
 * The value is echoed into a response header and into every log line that mentions the request, so
 * control characters would allow response splitting and log forgery. An unbounded value would let a
 * client inflate the size of every log entry it triggers.
 */
const CLIENT_SAFE = /^[A-Za-z0-9._~-]{1,64}$/;

export type RequestIdentity = {
  readonly requestId: string;
  /** Whether the id came from the caller or was minted here. Recorded so a client bug is distinguishable. */
  readonly source: "client" | "generated";
};

export const resolveRequestId = (incoming: string | string[] | undefined): RequestIdentity => {
  // A repeated header means two different ids; guessing which the client meant would produce log lines
  // that cannot be reconciled, so a duplicated header is treated as no header.
  const value = Array.isArray(incoming) ? undefined : incoming;
  if (value !== undefined && CLIENT_SAFE.test(value)) {
    return { requestId: value, source: "client" };
  }
  return { requestId: randomUUID(), source: "generated" };
};

/** The shape the exception filter reads back off the request. */
export type RequestWithId = { readonly requestId?: string; readonly headers?: Record<string, string | string[] | undefined> };

/**
 * The id to record for a request that has none.
 *
 * One word for one situation, shared by the log line the exception filter writes and the audit column a route
 * fills in. A request that reaches a controller always carries an id, because the middleware runs before
 * routing — so arriving here means a handler was reached some other way, and the trail should say that rather
 * than invent a correlation value that matches no log line.
 */
export const UNASSIGNED = "unassigned";

export const requestIdFrom = (request: RequestWithId | undefined): string =>
  typeof request?.requestId === "string" ? request.requestId : UNASSIGNED;

/** Exported so a caller or a test can build the arguments without casting. */
export type HeaderCarrier = { headers?: Record<string, string | string[] | undefined> };
export type MutableRequest = HeaderCarrier & Record<string, unknown>;
export type HeaderWriter = { setHeader: (name: string, value: string) => unknown };

/**
 * Attaches the id before routing, not inside a Nest middleware.
 *
 * A route-scoped middleware never runs for a request that matches nothing, and unmatched requests are
 * exactly where a correlation id is most useful — that is the 404 a user reports. Writing the header here
 * means every response carries it whether it came from a controller, the router, or the JSON parser.
 */
export const requestIdMiddleware =
  (header: string) =>
  (req: MutableRequest, res: HeaderWriter, next: () => void): void => {
    const identity = resolveRequestId(req.headers?.[header.toLowerCase()]);
    req.requestId = identity.requestId;
    res.setHeader(header, identity.requestId);
    next();
  };
