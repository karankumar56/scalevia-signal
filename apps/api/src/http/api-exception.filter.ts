import { Catch, Logger, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import { describeForLog, toErrorEnvelope } from "./error-envelope";
import { requestIdFrom, type RequestWithId } from "./request-context";

type ResponseLike = {
  readonly headersSent?: boolean;
  header: (name: string, value: string) => unknown;
  status: (code: number) => { json: (body: unknown) => unknown };
};

type RequestLike = RequestWithId & { readonly method?: string; readonly url?: string };

const logger = new Logger("http");

/**
 * The only place an uncaught throw becomes an HTTP response.
 *
 * Registered globally rather than per controller so a request rejected before routing — malformed JSON, an
 * unmatched path — still produces the envelope instead of Express's HTML error page.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<RequestLike>();
    const response = http.getResponse<ResponseLike>();
    const requestId = requestIdFrom(request);
    const { status, body } = toErrorEnvelope(error, requestId);
    const where = `${String(request?.method ?? "?")} ${String(request?.url ?? "?")}`;

    // A 5xx is ours to investigate, so the cause goes to the log — through the same redaction the response
    // uses, because a driver error is the usual place a connection string shows up.
    if (status >= 500) {
      logger.error(`${where} ${status} ${body.error.code} request_id=${requestId} cause=${describeForLog(error)}`);
    } else {
      logger.warn(`${where} ${status} ${body.error.code} request_id=${requestId}`);
    }

    if (response.headersSent === true) return;
    // Every handler sets `no-store` on what it returns, and a refusal is the response least likely to be
    // re-requested on purpose: a cached 401 keeps a working session signed out, and a cached 404 turns a
    // re-opened campaign link into a permanent "no such campaign". Set here rather than per handler because a
    // request rejected before routing — an unmatched path, an oversized body, unparsable JSON — has no handler.
    response.header("cache-control", "no-store");
    response.status(status).json(body);
  }
}
