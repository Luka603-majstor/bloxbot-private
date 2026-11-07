import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { OpencodeClient } from "@/lib/opencode/client";
import { qk } from "@/lib/queryKeys";
import {
  getStartupErrorPresentation,
  prefetchServerState,
  reconcileServerState,
  waitForOpenCodeServer,
} from "@/providers/OpenCodeClientProvider";

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
}

describe("OpenCode query lifecycle", () => {
  it("explains when a local OpenCode connection times out", () => {
    expect(
      getStartupErrorPresentation(new Error("OpenCode server did not respond within 30 seconds")),
    ).toMatchObject({
      message: "OpenCode couldn't connect",
      detail: expect.stringContaining("did not respond in time"),
    });
  });

  it("keeps successful startup snapshots when another endpoint fails", async () => {
    const client = {
      experimental: {
        session: { list: vi.fn().mockRejectedValue(new Error("sessions unavailable")) },
      },
      session: {
        status: vi.fn().mockResolvedValue({ data: { s1: { type: "idle" } } }),
      },
      provider: {
        list: vi.fn().mockResolvedValue({
          data: { all: [], connected: [], default: {} },
        }),
        auth: vi.fn().mockRejectedValue(new Error("auth unavailable")),
      },
    } as unknown as OpencodeClient;
    const queryClient = makeQueryClient();

    await expect(prefetchServerState(client, queryClient)).resolves.toBeUndefined();

    expect(queryClient.getQueryData(qk.sessions)).toBeUndefined();
    expect(queryClient.getQueryData(qk.statuses)).toEqual({ s1: { type: "idle" } });
    expect(queryClient.getQueryData(qk.providers)).toEqual({
      all: [],
      connected: [],
      default: {},
    });
  });

  it("fails startup when every server-state endpoint is unavailable", async () => {
    const unavailable = vi.fn().mockRejectedValue(new Error("unavailable"));
    const client = {
      experimental: { session: { list: unavailable } },
      session: { status: unavailable },
      provider: { list: unavailable, auth: unavailable },
    } as unknown as OpencodeClient;

    await expect(prefetchServerState(client, makeQueryClient())).rejects.toThrow(
      "OpenCode server state is unavailable",
    );
  });

  it("fails server polling with a bounded timeout instead of waiting forever", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connection refused")));
    const controller = new AbortController();
    try {
      const waiting = waitForOpenCodeServer(
        "http://127.0.0.1:4096",
        "token",
        controller.signal,
        2000,
      );
      const expectation = expect(waiting).rejects.toThrow("did not respond within 2 seconds");
      await vi.advanceTimersByTimeAsync(2000);
      await expectation;
    } finally {
      controller.abort();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("continues startup when one server-state endpoint hangs but others respond", async () => {
    vi.useFakeTimers();
    const client = {
      experimental: { session: { list: vi.fn(() => new Promise(() => {})) } },
      session: { status: vi.fn().mockResolvedValue({ data: {} }) },
      provider: {
        list: vi.fn().mockResolvedValue({ data: { all: [], connected: [], default: {} } }),
        auth: vi.fn().mockResolvedValue({ data: [] }),
      },
    } as unknown as OpencodeClient;
    const queryClient = makeQueryClient();
    try {
      const prefetch = prefetchServerState(client, queryClient);
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(prefetch).resolves.toBeUndefined();
      expect(queryClient.getQueryData(qk.providers)).toEqual({
        all: [],
        connected: [],
        default: {},
        authMethods: [],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("invalidates every active-session snapshot after SSE connects", async () => {
    const queryClient = makeQueryClient();
    const activeKeys = [
      qk.sessions,
      qk.statuses,
      qk.providers,
      qk.messages("s1"),
      qk.todos("s1"),
      qk.questions("s1"),
      qk.permissions("s1"),
    ];
    for (const queryKey of activeKeys) queryClient.setQueryData(queryKey, {});
    queryClient.setQueryData(qk.messages("s2"), {});

    await reconcileServerState(queryClient, "s1");

    for (const queryKey of activeKeys) {
      expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
    }
    expect(queryClient.getQueryState(qk.messages("s2"))?.isInvalidated).toBe(false);
  });
});
