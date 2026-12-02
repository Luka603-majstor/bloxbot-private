import type { ProviderListResponse } from "./opencode/types";

export interface AutoModelCandidate {
  providerID: string;
  modelID: string;
  score: number;
  reasons: string[];
}

interface ModelActivity {
  info: { id: string; role: string };
  parts: Array<{ type: string; text?: string }>;
}

export function rankAutoModels(
  providers: ProviderListResponse | undefined,
  prompt: string,
  requiresImages: boolean,
): AutoModelCandidate[] {
  if (!providers) return [];
  const connected = new Set(providers.connected);
  const models = providers.all.flatMap((provider) =>
    connected.has(provider.id)
      ? Object.values(provider.models).map((model) => ({ provider, model }))
      : [],
  );
  const active = models.filter(
    ({ model }) =>
      model.status !== "deprecated" &&
      model.capabilities.input.text &&
      model.capabilities.toolcall &&
      (!requiresImages || model.capabilities.input.image),
  );
  const maxCost = Math.max(
    0,
    ...active.map(({ model }) => model.cost.input + model.cost.output),
  );
  const promptNeedsReasoning =
    /\b(build|create|implement|debug|refactor|architect|script|luau|character|animation|environment|game|calculate|calculation|compute|estimate|measure|dimension|dimensions|optimize|optimization|compare|budget|formula|rate|ratio|percentage|distance|area|volume|scale)\b/i.test(
      prompt,
    ) || prompt.length > 500;

  return active
    .map(({ provider, model }): AutoModelCandidate => {
      const reasons = ["Connected provider", "Text and tool calling supported"];
      let score = 50;
      if (model.status === "active") {
        score += 12;
        reasons.push("Active model status");
      } else if (model.status === "beta") {
        score += 4;
        reasons.push("Beta model status");
      }
      if (promptNeedsReasoning && model.capabilities.reasoning) {
        score += 12;
        reasons.push("Reasoning support for a complex task");
      }
      if (model.limit.context >= 64_000) {
        score += 8;
        reasons.push("Large context window");
      }
      if (requiresImages && model.capabilities.input.image) {
        score += 8;
        reasons.push("Image input supported");
      }
      const cost = model.cost.input + model.cost.output;
      if (maxCost > 0) score += 10 * (1 - cost / maxCost);
      return {
        providerID: provider.id,
        modelID: model.id,
        score,
        reasons,
      };
    })
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.providerID.localeCompare(right.providerID) ||
        left.modelID.localeCompare(right.modelID),
    );
}

export function canSafelyFallbackAfterPromptFailure(
  beforeMessageIds: ReadonlySet<string>,
  currentMessages: readonly ModelActivity[],
  sessionIsBusy: boolean,
): boolean {
  if (sessionIsBusy) return false;
  for (const message of currentMessages) {
    if (beforeMessageIds.has(message.info.id) || message.info.role !== "assistant") continue;
    if (message.parts.some((part) => part.type !== "retry" && part.type !== "reasoning")) {
      return false;
    }
  }
  return true;
}
