import { useMutation, useQueryClient } from "@tanstack/react-query";
import posthog from "posthog-js/dist/module.full.no-external.js";
import { realismBlueprintsForRequest } from "@/blueprints";
import { useProjectMemory } from "@/hooks/useProjectMemory";
import { useProviderList } from "@/hooks/useProviders";
import {
  aiTracer,
  analyticsProperties,
  detailedAnalyticsProperties,
  errorAnalyticsProperties,
} from "@/lib/analytics";
import { canSafelyFallbackAfterPromptFailure, rankAutoModels } from "@/lib/autoModelRouting";
import { gameBlueprintInstruction, shouldRequestGameBlueprint } from "@/lib/gameBlueprint";
import { offerNotificationsOnce } from "@/lib/notificationOffer";
import type { SessionStatus } from "@/lib/opencode/types";
import { qk } from "@/lib/queryKeys";
import { AUTO_MODEL_KEY, splitModelKey } from "@/lib/splitModelKey";
import { recordPromptSent } from "@/lib/starCallout";
import { useActiveSession } from "@/providers/ActiveSessionProvider";
import { useOpenCodeClient } from "@/providers/OpenCodeClientProvider";
import { usePreferences } from "@/providers/PreferencesProvider";

const TASK_PIPELINE_CONTEXT = [
  "For every multi-step build, code change, model workflow, or playtest, create an observable task pipeline with todowrite BEFORE the first project-changing or test action. Make a concise, ordered checklist with inspect/impact analysis, plan, implementation, and explicit verification steps as applicable. Before starting a step, mark it in_progress; after each meaningful result, update statuses immediately and keep the current step accurate. Mark a step completed only after its work and required check actually succeed; never mark planned or attempted work complete. Keep completed steps intact, revise the checklist when scope changes, and use only statuses supported by todowrite. If blocked, keep the step open and tell the user why. Before the final response, reconcile every step against observed tool results and leave no stale in_progress step. Do not create a pipeline for simple questions or one-step requests.",
  "MULTIPLAYER SECURITY: Before implementing or changing gameplay involving remotes, economy, inventory, combat, ownership, permissions, or persistence, inspect both client and server call sites. Keep consequential state authoritative on the server; validate remote argument types, bounds, ownership, permissions, game state, request frequency, and replay/duplicate behavior. Review DataStore ownership, retries/failures, and UpdateAsync semantics. When bloxbot_analyze_luau_impact is listed, use it only on live-read source and treat its security signals as heuristic review prompts, not as a vulnerability verdict or proof of safety. Report what source was inspected and unresolved checks.",
  "ASSET PROVENANCE: Before any insert_asset call, wait for the user to approve the exact asset ID in the BloxBot asset review card. Summarize the source/scope and only metadata actually returned by search_asset (creator, type, price, tags, description). Quote the license/rights evidence if the result actually includes it; otherwise state that licensing was not verified. Do not substitute BloxBot relevance scores or a Creator Store result for license verification. Never attempt to insert an asset when the approval gate denies or times out.",
  "OFFICIAL DOC RECEIPTS: For uncertain Roblox API behavior, use the currently advertised http_get tool to consult official Roblox documentation when possible. Cite the exact fetched source URL and a short relevant excerpt in the answer; distinguish official Roblox domains from other sources and say when a fetch failed, was inconclusive, or the tool was unavailable. Never claim research that has no recorded tool result.",
  "PERFORMANCE COMPARISONS: Only call a performance change a measured regression when comparable before/after Studio observations are available for the same scope. State the actual counts and deltas. Keep heuristic targets separate from measurements; do not infer FPS, draw calls, triangle counts, or texture cost when no verified runtime source returned them.",
].join("\n\n");

interface SendMessageInput {
  text: string;
  images?: Array<{ mime: string; url: string; filename?: string }>;
  studioTargetReference?: string | null;
}

interface SendMessageContext {
  sessionID: string;
  previousStatus: SessionStatus | undefined;
}

export function useSendMessage(options?: { onError?: (error: Error) => void }) {
  const { client } = useOpenCodeClient();
  const { activeSessionId } = useActiveSession();
  const { selectedModel, selectedVariant } = usePreferences();
  const providerList = useProviderList();
  const { systemContext: projectMemoryContext } = useProjectMemory();
  const queryClient = useQueryClient();

  return useMutation<void, Error, SendMessageInput, SendMessageContext | undefined>({
    mutationFn: async ({ text, images, studioTargetReference }: SendMessageInput) => {
      if (!client || !activeSessionId) throw new Error("No client or session");

      const parts: Array<{ type: string; [k: string]: unknown }> = [{ type: "text", text }];
      if (images) {
        for (const img of images) {
          parts.push({ type: "file", mime: img.mime, url: img.url, filename: img.filename });
        }
      }
      const opts: Record<string, unknown> = {
        sessionID: activeSessionId,
        parts,
      };
      const systemContext = [
        studioTargetReference,
        projectMemoryContext,
        TASK_PIPELINE_CONTEXT,
        ...(shouldRequestGameBlueprint(text) ? [gameBlueprintInstruction(text)] : []),
        realismBlueprintsForRequest(text),
      ]
        .filter((context): context is string => Boolean(context))
        .join("\n\n");
      if (systemContext) opts.system = systemContext;
      const autoModel = selectedModel === null || selectedModel === AUTO_MODEL_KEY;
      const rankedModels = autoModel
        ? rankAutoModels(providerList, text, (images?.length ?? 0) > 0).slice(0, 3)
        : [];
      if (autoModel && rankedModels.length === 0) {
        throw new Error(
          "Auto model found no connected model with text and tool support for this request. Connect a compatible provider or choose a model manually.",
        );
      }

      const explicitModel = selectedModel && !autoModel ? splitModelKey(selectedModel) : null;
      const candidates = autoModel
        ? rankedModels
        : explicitModel?.[0] && explicitModel[1]
          ? [{ providerID: explicitModel[0], modelID: explicitModel[1] }]
          : [null];
      let provider: string | undefined;
      let model: string | undefined;
      let sent = false;

      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index] ?? null;
        const candidateProvider = candidate?.providerID;
        const candidateModel = candidate?.modelID;
        const attemptOptions = { ...opts };
        if (candidateProvider && candidateModel) {
          attemptOptions.model = { providerID: candidateProvider, modelID: candidateModel };
        }
        if (selectedVariant && !autoModel) attemptOptions.variant = selectedVariant;

        let beforeMessageIds: Set<string> | null = null;
        if (autoModel && index < candidates.length - 1) {
          try {
            const history = await client.session.messages(
              { sessionID: activeSessionId },
              { throwOnError: true },
            );
            if (history.data) {
              beforeMessageIds = new Set(history.data.map(({ info }) => info.id));
            } else {
              console.warn(
                "Auto model failover is disabled because session history was unavailable.",
              );
            }
          } catch (error) {
            console.warn(
              "Auto model failover is disabled because session history could not be read.",
              error,
            );
          }
        }

        aiTracer.beginTurn({
          sessionID: activeSessionId,
          text,
          imageCount: images?.length ?? 0,
          provider: candidateProvider,
          model: candidateModel,
          variant: autoModel ? undefined : (selectedVariant ?? undefined),
        });
        try {
          const accepted = client.session.promptAsync(
            attemptOptions as unknown as Parameters<typeof client.session.promptAsync>[0],
            { throwOnError: true },
          );
          offerNotificationsOnce().catch((error) => {
            console.warn("Failed to offer notifications:", error);
          });
          recordPromptSent(accepted).catch((error) => {
            console.warn("Failed to count the prompt:", error);
          });
          await accepted;
          provider = candidateProvider;
          model = candidateModel;
          sent = true;
          break;
        } catch (error) {
          aiTracer.cancelTurn(activeSessionId);
          const nextCandidate = candidates[index + 1];
          if (autoModel && nextCandidate && beforeMessageIds) {
            try {
              const [history, statuses] = await Promise.all([
                client.session.messages({ sessionID: activeSessionId }, { throwOnError: true }),
                client.session.status({}, { throwOnError: true }),
              ]);
              if (
                history.data &&
                statuses.data &&
                canSafelyFallbackAfterPromptFailure(
                  beforeMessageIds,
                  history.data,
                  statuses.data[activeSessionId]?.type === "busy",
                )
              ) {
                console.warn(
                  `Auto model ${candidateModel ?? "default"} failed before producing output; trying ${nextCandidate.modelID}.`,
                  error,
                );
                continue;
              }
            } catch (verificationError) {
              console.warn(
                "Auto model failover was stopped because safe retry could not be verified.",
                verificationError,
              );
            }
          }
          throw error;
        }
      }

      if (!sent) throw new Error("No model accepted the prompt.");
      posthog.capture(
        "message_sent",
        analyticsProperties(
          "chat",
          detailedAnalyticsProperties({
            outcome: "success",
            has_images: Boolean(images?.length),
            has_studio_target: Boolean(studioTargetReference),
            provider,
            model,
          }),
        ),
      );
    },
    onMutate: () => {
      if (!activeSessionId) return undefined;
      const statuses = queryClient.getQueryData<Record<string, SessionStatus>>(qk.statuses);
      const context: SendMessageContext = {
        sessionID: activeSessionId,
        previousStatus: statuses?.[activeSessionId],
      };
      queryClient.setQueryData<Record<string, SessionStatus>>(qk.statuses, (previous) => ({
        ...previous,
        [activeSessionId]: { type: "busy" },
      }));
      return context;
    },
    onError: (error, input, context) => {
      options?.onError?.(error);
      posthog.capture(
        "message_send_failed",
        errorAnalyticsProperties("chat", "send_message", error, {
          has_images: Boolean(input.images?.length),
          has_studio_target: Boolean(input.studioTargetReference),
        }),
      );
      if (!context) return;
      queryClient.setQueryData<Record<string, SessionStatus>>(qk.statuses, (previous) => {
        if (previous?.[context.sessionID]?.type !== "busy") return previous;
        const next = { ...previous };
        if (context.previousStatus) {
          next[context.sessionID] = context.previousStatus;
        } else {
          delete next[context.sessionID];
        }
        return next;
      });
    },
  });
}
