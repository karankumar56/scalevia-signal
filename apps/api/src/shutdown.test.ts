import { describe, expect, it, vi } from "vitest";
import { createShutdown } from "./bootstrap";

/**
 * The stop path of the process, without a process.
 *
 * `main.ts` is glue, but these two properties are not: the pool must be released even when the listener
 * fails to close, and a second Ctrl-C must not run the same teardown twice.
 */
describe("shutdown", () => {
  it("stops the listener before it releases the pool", async () => {
    const order: string[] = [];
    const shutdown = createShutdown({
      stop: async () => {
        order.push("stop");
      },
      release: async () => {
        order.push("release");
      },
    });

    expect(await shutdown.run("SIGINT")).toBe("ran");
    expect(order).toEqual(["stop", "release"]);
  });

  it("releases the pool even when the listener refuses to close", async () => {
    const release = vi.fn(async () => {});
    const shutdown = createShutdown({
      stop: () => {
        throw new Error("close failed: handle is busy");
      },
      release,
    });

    await expect(shutdown.run("SIGTERM")).rejects.toThrow("handle is busy");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("ignores a second signal while the first is still draining", async () => {
    let releases = 0;
    let resolveStop: () => void = () => {};
    const shutdown = createShutdown({
      stop: () =>
        new Promise<void>((resolve) => {
          resolveStop = () => resolve();
        }),
      release: async () => {
        releases += 1;
      },
    });

    const first = shutdown.run("SIGINT");
    expect(await shutdown.run("SIGINT")).toBe("skipped");
    resolveStop();

    expect(await first).toBe("ran");
    expect(releases).toBe(1);
  });

  it("announces the reason exactly once", async () => {
    const notices: string[] = [];
    const shutdown = createShutdown(
      { stop: async () => {}, release: async () => {} },
      (message) => {
        notices.push(message);
      },
    );

    await shutdown.run("SIGTERM");
    await shutdown.run("SIGTERM");
    expect(notices).toEqual(["SIGTERM: stopping"]);
  });
});
