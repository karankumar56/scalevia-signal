import { describe, expect, it } from "vitest";
import { failureCode, runProbes, type ReadinessProbe } from "./readiness";

const pgError = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code }) as Error;

describe("probe failure codes", () => {
  it.each([
    ["28P01", "authentication_failed"],
    ["ECONNREFUSED", "unreachable"],
    ["ETIMEDOUT", "unreachable"],
    ["SELF_SIGNED_CERT_IN_CHAIN", "tls_trust"],
    ["CERT_HAS_EXPIRED", "tls_trust"],
    ["42P01", "schema_missing"],
    ["42501", "permission_denied"],
    ["23503", "23503"],
  ])("publishes a stable code for %s", (code, expected) => {
    expect(failureCode(pgError(code, `connect to postgres://u:hunter2@db.internal:5432 failed`))).toBe(
      expected,
    );
  });

  it("drops a code that is not a recognisable token instead of echoing it", () => {
    expect(failureCode(Object.assign(new Error("x"), { code: "host db.internal refused" }))).toBe("failed");
    expect(failureCode(new Error("no code"))).toBe("failed");
    expect(failureCode(undefined)).toBe("failed");
    expect(failureCode({ code: 42 })).toBe("failed");
  });
});

describe("running probes", () => {
  it("reports ok when nothing fails", async () => {
    const result = await runProbes([{ name: "database", check: async () => undefined }]);
    expect(result.status).toBe("ok");
    const check = result.checks[0];
    expect(check?.name).toBe("database");
    expect(check?.ok).toBe(true);
    expect(check && "detailCode" in check).toBe(false);
    expect(check?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("reports degraded with a code, and never the reason", async () => {
    const probes: readonly ReadinessProbe[] = [
      {
        name: "database",
        check: () => {
          throw pgError("ECONNREFUSED", "connect ECONNREFUSED 10.0.0.5:5432 password=hunter2");
        },
      },
    ];
    const result = await runProbes(probes);
    expect(result.status).toBe("degraded");
    expect(result.checks[0]?.detailCode).toBe("unreachable");
    const text = JSON.stringify(result);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("10.0.0.5");
  });

  it("captures a synchronous throw from a probe", async () => {
    const result = await runProbes([
      {
        name: "queue",
        check: () => {
          throw new Error("redis is down");
        },
      },
    ]);
    expect(result.status).toBe("degraded");
    expect(result.checks[0]?.detailCode).toBe("failed");
  });

  it("gives up on a hung probe at its own deadline", async () => {
    const started = performance.now();
    const result = await runProbes(
      [{ name: "database", check: () => new Promise(() => {}) }],
      25,
    );
    const elapsed = performance.now() - started;
    expect(result.checks[0]?.detailCode).toBe("timeout");
    expect(elapsed).toBeLessThan(1_000);
  });

  it("does not leave a late rejection unhandled", async () => {
    const rejections: unknown[] = [];
    const record = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", record);
    try {
      await runProbes(
        [
          {
            name: "database",
            check: () =>
              new Promise((_resolve, reject) => {
                setTimeout(() => reject(new Error("arrived after the deadline")), 20);
              }),
          },
        ],
        2,
      );
      await new Promise((resolve) => setTimeout(resolve, 60));
    } finally {
      process.off("unhandledRejection", record);
    }
    expect(rejections).toEqual([]);
  });

  it("reports ok with no probes configured", async () => {
    const result = await runProbes([]);
    expect(result).toEqual({ status: "ok", checks: [] });
  });
});
