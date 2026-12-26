export type ReadinessProbe = {
  /** Stable across releases; dashboards and the desktop shell match on it. */
  readonly name: string;
  readonly check: () => Promise<unknown> | unknown;
};

export type ProbeCheck = {
  readonly name: string;
  readonly ok: boolean;
  /** Machine-readable cause. Never the underlying error text, which quotes hosts and credentials. */
  readonly detailCode?: string;
  readonly durationMs: number;
};

export type ReadinessResult = {
  readonly status: "ok" | "degraded";
  readonly checks: readonly ProbeCheck[];
};

/**
 * A probe slower than this is reported as failed.
 *
 * The endpoint exists so a load balancer and the desktop client can answer "will work now?". A hung
 * dependency must not turn that into a hung request, and a readiness check that outlives its own timeout
 * is worse than one that reports a problem.
 */
export const PROBE_TIMEOUT_MS = 2_000;

class ProbeTimeout extends Error {
  override readonly name = "ProbeTimeout";
}

const DRIVER_CODES: Readonly<Record<string, string>> = {
  ECONNREFUSED: "unreachable",
  ENOTFOUND: "unreachable",
  ENODATA: "unreachable",
  ETIMEDOUT: "unreachable",
  ECONNRESET: "unreachable",
  EHOSTUNREACH: "unreachable",
  "28P01": "authentication_failed",
  "3D000": "database_unavailable",
  "42501": "permission_denied",
  "42P01": "schema_missing",
  SELF_SIGNED_CERT_IN_CHAIN: "tls_trust",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "tls_trust",
  CERT_HAS_EXPIRED: "tls_trust",
  ERR_SSL_WRONG_VERSION_NUMBER: "tls_handshake",
};

/** Turns a thrown value into a code worth publishing, without repeating what the value said. */
export const failureCode = (error: unknown): string => {
  if (error instanceof ProbeTimeout) return "timeout";
  const raw = (error as { code?: unknown } | null)?.code;
  if (typeof raw === "string") {
    const mapped = DRIVER_CODES[raw];
    if (mapped !== undefined) return mapped;
    // Node uses short upper tokens and PostgreSQL uses five-character codes like 23503, so an unexpected
    // one in either form is still safe to publish. Anything looser is dropped rather than echoed.
    if (/^[A-Z0-9]{3,24}$/.test(raw)) return raw.toLowerCase();
  }
  return "failed";
};

const withTimeout = async (work: Promise<unknown>, ms: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // racing settles every branch, so a check that rejects after its own timeout is not an unhandled
    // rejection; the underlying statement still ends on its own timeout.
    await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ProbeTimeout()), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

export const runProbes = async (
  probes: readonly ReadinessProbe[],
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<ReadinessResult> => {
  const checks: ProbeCheck[] = [];

  for (const probe of probes) {
    const eachStarted = performance.now();
    let failure: string | undefined;
    try {
      await withTimeout(Promise.resolve().then(probe.check), timeoutMs);
    } catch (error) {
      failure = failureCode(error);
    }
    const durationMs = Math.round(performance.now() - eachStarted);
    checks.push(
      failure === undefined
        ? { name: probe.name, ok: true, durationMs }
        : { name: probe.name, ok: false, durationMs, detailCode: failure },
    );
  }

  return { status: checks.every((check) => check.ok) ? "ok" : "degraded", checks };
};
