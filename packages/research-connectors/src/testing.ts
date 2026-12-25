import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Test support only: a local `node:http` server bound to 127.0.0.1 on an ephemeral
 * port, so the suite never needs internet access. It is exported for tests and is
 * deliberately not part of `index.ts`.
 */
export interface TestServer {
  origin: string;
  port: number;
  url(path: string): string;
  /** Request paths in arrival order, including the query string. */
  paths(): string[];
  /** Headers of each request, so credential forwarding can be asserted. */
  requests(): { path: string; headers: Record<string, string | string[] | undefined> }[];
  close(): Promise<void>;
}

export const startTestServer = async (
  handler: http.RequestListener,
): Promise<TestServer> => {
  const seen: {
    path: string;
    headers: Record<string, string | string[] | undefined>;
  }[] = [];
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url ?? "", headers: req.headers });
    handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  const host = "127.0.0.1";
  return {
    origin: `http://${host}:${address.port}`,
    port: address.port,
    url: (path: string) => `http://${host}:${address.port}${path}`,
    paths: () => seen.map((entry) => entry.path),
    requests: () => seen,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

/** A resolver whose answers change per call, for rebinding tests. */
export const scriptedResolver = (
  answers: string[][],
  onLookup?: (hostname: string, call: number) => void,
): { lookup: (hostname: string) => Promise<string[]>; calls(): number; hostnames(): string[] } => {
  const hostnames: string[] = [];
  let call = 0;
  return {
    async lookup(hostname: string) {
      onLookup?.(hostname, call);
      hostnames.push(hostname);
      const answer = answers[Math.min(call, answers.length - 1)] ?? [];
      call += 1;
      return answer;
    },
    calls: () => call,
    hostnames: () => hostnames,
  };
};
