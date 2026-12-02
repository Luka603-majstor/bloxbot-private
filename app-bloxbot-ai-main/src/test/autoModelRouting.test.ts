import { describe, expect, it } from "vitest";

import {
  canSafelyFallbackAfterPromptFailure,
  rankAutoModels,
} from "../lib/autoModelRouting";
import type { ProviderListResponse } from "../lib/opencode/types";

const providers: ProviderListResponse = {
  all: [
    {
      id: "provider-a",
      name: "Provider A",
      source: "api",
      env: [],
      options: {},
      models: {
        text: {
          id: "text",
          providerID: "provider-a",
          api: { id: "text", url: "", npm: "" },
          name: "Text model",
          capabilities: {
            temperature: true,
            reasoning: true,
            attachment: false,
            toolcall: true,
            input: { text: true, image: false, audio: false, video: false, pdf: false },
            output: { text: true, image: false, audio: false, video: false, pdf: false },
            interleaved: false,
          },
          cost: { input: 1, output: 1, cache: { read: 0, write: 0 } },
          limit: { context: 128_000, output: 16_000 },
          status: "active",
          options: {},
          headers: {},
          release_date: "",
        },
        fast: {
          id: "fast",
          providerID: "provider-a",
          api: { id: "fast", url: "", npm: "" },
          name: "Fast model",
          capabilities: {
            temperature: true,
            reasoning: false,
            attachment: false,
            toolcall: true,
            input: { text: true, image: false, audio: false, video: false, pdf: false },
            output: { text: true, image: false, audio: false, video: false, pdf: false },
            interleaved: false,
          },
          cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
          limit: { context: 128_000, output: 16_000 },
          status: "active",
          options: {},
          headers: {},
          release_date: "",
        },
        deprecated: {
          id: "deprecated",
          providerID: "provider-a",
          api: { id: "deprecated", url: "", npm: "" },
          name: "Deprecated model",
          capabilities: {
            temperature: true,
            reasoning: false,
            attachment: false,
            toolcall: true,
            input: { text: true, image: true, audio: false, video: false, pdf: false },
            output: { text: true, image: false, audio: false, video: false, pdf: false },
            interleaved: false,
          },
          cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
          limit: { context: 128_000, output: 16_000 },
          status: "deprecated",
          options: {},
          headers: {},
          release_date: "",
        },
      },
    },
    {
      id: "provider-b",
      name: "Provider B",
      source: "api",
      env: [],
      options: {},
      models: {
        noTools: {
          id: "noTools",
          providerID: "provider-b",
          api: { id: "noTools", url: "", npm: "" },
          name: "No tools",
          capabilities: {
            temperature: true,
            reasoning: true,
            attachment: true,
            toolcall: false,
            input: { text: true, image: true, audio: false, video: false, pdf: false },
            output: { text: true, image: false, audio: false, video: false, pdf: false },
            interleaved: false,
          },
          cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
          limit: { context: 128_000, output: 16_000 },
          status: "active",
          options: {},
          headers: {},
          release_date: "",
        },
      },
    },
  ],
  connected: ["provider-a"],
  default: {},
};

describe("automatic model routing", () => {
  it("uses only connected active models with required tools and media support", () => {
    expect(rankAutoModels(providers, "Build a game", false).map((model) => model.modelID))
      .toEqual(["text", "fast"]);
    expect(rankAutoModels(providers, "Describe this", true)).toEqual([]);
  });

  it("prioritizes reasoning models for short quantitative prompts", () => {
    expect(rankAutoModels(providers, "Calculate the dimensions", false).map((model) => model.modelID))
      .toEqual(["text", "fast"]);
    expect(rankAutoModels(providers, "Quick summary", false).map((model) => model.modelID))
      .toEqual(["fast", "text"]);
  });

  it("does not fail over while work is running or after output/tool activity", () => {
    const before = new Set(["old-message"]);
    expect(canSafelyFallbackAfterPromptFailure(before, [], true)).toBe(false);
    expect(
      canSafelyFallbackAfterPromptFailure(
        before,
        [{ info: { id: "assistant", role: "assistant" }, parts: [{ type: "tool" }] }],
        false,
      ),
    ).toBe(false);
    expect(
      canSafelyFallbackAfterPromptFailure(
        before,
        [{ info: { id: "assistant", role: "assistant" }, parts: [{ type: "retry" }] }],
        false,
      ),
    ).toBe(true);
  });
});
