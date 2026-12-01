import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PlaytestPanel from "@/components/PlaytestPanel";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { setDetailedAnalyticsEnabled } from "@/lib/analytics";
import type { Message, Part } from "@/lib/opencode/types";
import { qk } from "@/lib/queryKeys";
import type { MessagesCache } from "@/lib/sseDispatch";
import { ActiveSessionContext } from "@/providers/ActiveSessionProvider";
import { OpenCodeClientContext } from "@/providers/OpenCodeClientProvider";
import { PreferencesProvider } from "@/providers/PreferencesProvider";
import type { MessageWithParts } from "@/types";

const { capture, pipelineState } = vi.hoisted(() => ({
  capture: vi.fn(),
  pipelineState: { value: null as unknown },
}));
const project = vi.hoisted(() => ({
  selected: { key: "studio-a", label: "Test Place", placeId: "123" },
}));
vi.mock("posthog-js/dist/module.full.no-external.js", () => ({
  default: { capture, register: vi.fn() },
}));
vi.mock("@/providers/StudioTargetProvider", () => ({
  useStudioTargetOptional: () => ({ selected: project.selected }),
}));
vi.mock("@/hooks/useTaskPipeline", () => ({
  useTaskPipeline: () => pipelineState.value,
}));

const CHAT: MessageWithParts[] = [
  {
    info: { id: "m1", role: "user" } as Message,
    parts: [{ type: "text", text: "Build a round system" } as Part],
  },
];

const PLAN = {
  goal: "Test rounds",
  steps: ["Start a round"],
  watchFor: ["Console errors"],
  successCriteria: ["Round completes"],
};

function plannerClient(prompt: ReturnType<typeof vi.fn>) {
  return {
    session: {
      create: vi.fn().mockResolvedValue({ data: { id: "planner" } }),
      prompt,
      delete: vi.fn().mockResolvedValue({}),
      promptAsync: vi.fn().mockResolvedValue({}),
    },
    permission: {
      list: vi.fn().mockResolvedValue({ data: [] }),
      reply: vi.fn().mockResolvedValue({ data: true }),
    },
  };
}

function Harness({
  client,
  onClose = vi.fn(),
  messages = CHAT,
  detailedAnalytics = "disabled",
}: {
  client: Record<string, unknown>;
  onClose?: () => void;
  messages?: MessageWithParts[];
  detailedAnalytics?: "enabled" | "disabled";
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(qk.config, {
    lastModel: "anthropic/claude",
    hiddenModels: [],
    theme: "system",
    detailedAnalytics,
    analyticsNoticeVersion: 2,
  });
  queryClient.setQueryData<MessagesCache>(qk.messages("active"), {
    messageIds: messages.map((m) => m.info.id),
    messagesById: Object.fromEntries(messages.map((m) => [m.info.id, m])),
  });
  queryClient.setQueryData(qk.providers, {
    all: [
      {
        id: "anthropic",
        name: "Anthropic",
        env: [],
        models: { "claude-3.5-sonnet": { id: "claude-3.5-sonnet", name: "Claude 3.5 Sonnet" } },
      },
    ],
    connected: ["anthropic"],
    default: { anthropic: "claude-3.5-sonnet" },
  });
  const activeSessionIdRef = useRef<string | null>("active");
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <OpenCodeClientContext.Provider
          value={{
            client: client as never,
            status: "ready",
            port: 1,
            ready: true,
            initError: null,
          }}
        >
          <ActiveSessionContext.Provider
            value={{
              activeSessionId: "active",
              activeSessionIdRef,
              selectSession: async () => {},
              clearSession: () => {},
            }}
          >
            <PreferencesProvider>
              <PlaytestPanel onClose={onClose} />
              <Toaster />
            </PreferencesProvider>
          </ActiveSessionContext.Provider>
        </OpenCodeClientContext.Provider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

function capturedEvents(): string[] {
  return capture.mock.calls.map(([event]) => event as string);
}

describe("PlaytestPanel", () => {
  beforeEach(() => {
    capture.mockClear();
    pipelineState.value = null;
    localStorage.clear();
  });
  afterEach(() => setDetailedAnalyticsEnabled(false));

  it("generates through a hidden session, then sends the edited plan normally", async () => {
    const onClose = vi.fn();
    const client = plannerClient(vi.fn());
    client.session.prompt.mockResolvedValue({ data: { info: { structured: PLAN }, parts: [] } });
    pipelineState.value = {
      blueprint: { coreGameplayLoop: "Collect gems, upgrade, repeat." },
      criterionValidations: [
        {
          criterion: {
            id: "gem-purchase",
            description: "Purchasing a gem upgrade deducts the correct cost.",
          },
          status: "needs_user_playtest",
        },
      ],
    };
    localStorage.setItem(
      "bloxbot-project-memory:v1:place%3A123",
      JSON.stringify({
        gameStyleGuide: "Rounds should feel quick and playful.",
        codingConventions: "",
        antiPatterns: [],
      }),
    );

    render(<Harness client={client} onClose={onClose} />);
    expect(client.session.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Generate from chat" }));
    expect(capture).toHaveBeenCalledWith("generation_started", {
      analytics_schema_version: 1,
      feature: "playtest",
    });
    expect(await screen.findByDisplayValue("Test rounds")).toBeInTheDocument();
    expect(capture).toHaveBeenCalledWith("generation_succeeded", {
      analytics_schema_version: 1,
      feature: "playtest",
      attempts: 1,
    });
    expect(capturedEvents()).not.toContain("generation_failed");
    expect(client.session.prompt).toHaveBeenCalledOnce();
    expect(client.session.prompt.mock.calls[0][0]).toMatchObject({
      sessionID: "planner",
      format: { type: "json_schema" },
    });
    expect(client.session.prompt.mock.calls[0][0].system).toContain(
      "Rounds should feel quick and playful.",
    );
    expect(client.session.prompt.mock.calls[0][0].parts[0].text).toContain("gem-purchase");
    expect(screen.getByText("Needs playtest")).toBeInTheDocument();
    expect(client.session.create.mock.calls[0][0].metadata).toMatchObject({ bloxbotHidden: true });
    expect(client.session.delete).toHaveBeenCalledWith({ sessionID: "planner" });

    fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "Test two rounds" } });
    fireEvent.click(screen.getByRole("button", { name: "Run playtest" }));
    await waitFor(() => expect(client.session.promptAsync).toHaveBeenCalledOnce());
    expect(client.session.promptAsync.mock.calls[0][0].sessionID).toBe("active");
    expect(client.session.promptAsync.mock.calls[0][0].parts[0].text).toContain("Test two rounds");
    expect(client.session.promptAsync.mock.calls[0][0].parts[0].text).toContain("gem-purchase");
    expect(client.session.promptAsync.mock.calls[0][0].tools).toBeUndefined();
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the planner's model error instead of calling the plan invalid", async () => {
    const client = plannerClient(
      vi.fn().mockResolvedValue({
        data: {
          info: {
            error: {
              name: "APIError",
              data: {
                message: "OpenCode's free tier can only be used from within OpenCode",
                statusCode: 403,
                isRetryable: false,
              },
            },
          },
          parts: [],
        },
      }),
    );
    render(<Harness client={client} detailedAnalytics="enabled" />);
    fireEvent.click(screen.getByRole("button", { name: "Generate from chat" }));
    expect(
      await screen.findByText("OpenCode's free tier can only be used from within OpenCode"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/invalid test plan/)).not.toBeInTheDocument();
    expect(capture).toHaveBeenCalledWith(
      "generation_failed",
      expect.objectContaining({
        error_category: "model_error",
        model_error_name: "APIError",
        error_message: "OpenCode's free tier can only be used from within OpenCode",
        attempts: 1,
      }),
    );
    // A provider error isn't retried.
    expect(client.session.prompt).toHaveBeenCalledOnce();
    expect(client.session.delete).toHaveBeenCalledWith({ sessionID: "planner" });
  });

  it("reminds the planner once in the same session when it returns no structured output (#119)", async () => {
    const client = plannerClient(
      vi
        .fn()
        .mockResolvedValueOnce({
          data: {
            info: {
              error: {
                name: "StructuredOutputError",
                data: { message: "Model did not produce structured output", retries: 2 },
              },
            },
          },
        })
        .mockResolvedValueOnce({ data: { info: { structured: PLAN } } }),
    );
    render(<Harness client={client} />);
    fireEvent.click(screen.getByRole("button", { name: "Generate from chat" }));
    expect(await screen.findByDisplayValue("Test rounds")).toBeInTheDocument();

    expect(client.session.create).toHaveBeenCalledOnce();
    expect(client.session.prompt).toHaveBeenCalledTimes(2);
    const retry = client.session.prompt.mock.calls[1][0];
    expect(retry).toMatchObject({ sessionID: "planner", format: { type: "json_schema" } });
    expect(retry.parts[0].text).toContain("one JSON object");
    expect(retry.parts[0].text).not.toContain("CHAT HISTORY");
    expect(capture).toHaveBeenCalledWith("generation_succeeded", {
      analytics_schema_version: 1,
      feature: "playtest",
      attempts: 2,
    });
    expect(capturedEvents()).not.toContain("generation_failed");
  });

  it("turns generate off in a chat with no text and keeps manual entry", () => {
    const client = plannerClient(vi.fn());
    render(
      <Harness
        client={client}
        messages={[
          {
            info: { id: "m1", role: "assistant" } as Message,
            parts: [{ type: "tool" } as Part, { type: "text", text: "   " } as Part],
          },
        ]}
      />,
    );
    const generate = screen.getByRole("button", { name: "Generate from chat" });
    expect(generate).toBeDisabled();
    expect(generate).toHaveAccessibleDescription(
      "Plans are built from this chat. Send a message first, or write your own.",
    );
    fireEvent.click(generate);
    expect(client.session.create).not.toHaveBeenCalled();
    expect(capturedEvents()).not.toContain("generation_started");
    expect(capturedEvents()).not.toContain("generation_failed");

    const manual = screen.getByRole("button", { name: "Write my own" });
    expect(manual).toBeEnabled();
    fireEvent.click(manual);
    expect(screen.getByLabelText("Goal")).toHaveValue("");
    // With a manual plan open, Regenerate is off and says why.
    const regenerate = screen.getByRole("button", { name: "Regenerate" });
    expect(regenerate).toBeDisabled();
    expect(regenerate).toHaveAccessibleDescription(
      "Regenerate builds a plan from this chat. Send a message first.",
    );
  });
});
