import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useProjectMemory } from "@/hooks/useProjectMemory";
import { modelErrorDetail } from "@/lib/modelError";
import {
  buildPlaytestHistory,
  type GeneratedPlaytestPlan,
  InvalidPlaytestPlanError,
  MAX_PLAYTEST_PLAN_ATTEMPTS,
  NoPlaytestContextError,
  PLAYTEST_PLAN_REMINDER,
  PLAYTEST_PLAN_SCHEMA,
  PlaytestPlannerError,
  PlaytestRequestError,
  parsePlaytestPlan,
} from "@/lib/playtestPlan";
import { qk } from "@/lib/queryKeys";
import { splitModelKey } from "@/lib/splitModelKey";
import type { MessagesCache } from "@/lib/sseDispatch";
import { useActiveSession } from "@/providers/ActiveSessionProvider";
import { useOpenCodeClient } from "@/providers/OpenCodeClientProvider";
import { usePreferences } from "@/providers/PreferencesProvider";

/**
 * Builds a playtest plan from the active chat in a hidden, temporary session
 * whose tools never run, using OpenCode's structured output. A reply with no
 * valid plan gets one reminder in the same session.
 */
export function useGeneratePlaytestPlan() {
  const { client } = useOpenCodeClient();
  const { activeSessionId } = useActiveSession();
  const { selectedModel, selectedVariant } = usePreferences();
  const { systemContext: projectMemoryContext } = useProjectMemory();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input?: {
      coreGameplayLoop?: string;
      acceptanceCriteria?: readonly {
        id: string;
        description: string;
        status: "verified" | "needs_user_playtest" | "unresolved";
      }[];
    }): Promise<GeneratedPlaytestPlan> => {
      if (!client || !activeSessionId) throw new Error("Open a chat before creating a playtest.");
      const cache = queryClient.getQueryData<MessagesCache>(qk.messages(activeSessionId));
      const messages = (cache?.messageIds ?? []).flatMap((id) => {
        const message = cache?.messagesById[id];
        return message ? [message] : [];
      });
      const history = buildPlaytestHistory(messages);
      if (!history) throw new NoPlaytestContextError();
      const blueprintContext = input?.coreGameplayLoop
        ? [
            "FOCUSED GAME BLUEPRINT",
            `Core gameplay loop: ${input.coreGameplayLoop}`,
            "Acceptance criteria:",
            ...(input.acceptanceCriteria ?? []).map(
              ({ id, status, description }) => `- [${status}] ${id}: ${description}`,
            ),
          ].join("\n")
        : "";

      let model: { providerID: string; modelID: string } | undefined;
      if (selectedModel) {
        const [providerID, modelID] = splitModelKey(selectedModel);
        if (providerID && modelID) model = { providerID, modelID };
      }

      const created = await client.session.create(
        {
          title: "Playtest plan (temporary)",
          metadata: { bloxbotHidden: true, purpose: "playtest-plan" },
        },
        { throwOnError: true },
      );
      const planningSessionId = created.data?.id;
      if (!planningSessionId) throw new Error("Couldn't start the playtest planner.");
      try {
        let text = `Create a focused playtest plan for the work described below. Make each step directly executable and each success criterion observable. Include each blueprint acceptance criterion in the plan's success criteria. Existing status labels are app-verified context only; do not claim a check passed or change its status.\n\n${blueprintContext ? `${blueprintContext}\n\n` : ""}CHAT HISTORY\n${history}`;
        for (let attempts = 1; ; attempts += 1) {
          const response = await client.session
            .prompt(
              {
                sessionID: planningSessionId,
                model,
                variant: selectedVariant ?? undefined,
                format: { type: "json_schema", schema: PLAYTEST_PLAN_SCHEMA, retryCount: 2 },
                system: [
                  "You create concise, practical Roblox playtest plans from conversation history. Answer only with the JSON plan. Never call a tool and never modify files or Roblox Studio.",
                  projectMemoryContext,
                ]
                  .filter((context): context is string => Boolean(context))
                  .join("\n\n"),
                parts: [{ type: "text", text }],
              },
              { throwOnError: true },
            )
            .catch((error: unknown) => {
              throw new PlaytestRequestError(error, attempts);
            });
          const info = response.data?.info;
          let failure: Error;
          if (info?.error) {
            failure = new PlaytestPlannerError(
              modelErrorDetail(info.error) ?? "The planner's model didn't answer.",
              info.error.name,
              attempts,
            );
            // Only a missing structured answer is worth a reminder. Provider
            // errors (quota, auth, rate limit) won't change on a retry.
            if (info.error.name !== "StructuredOutputError") throw failure;
          } else {
            try {
              return { plan: parsePlaytestPlan(info?.structured), attempts };
            } catch (error) {
              failure = new InvalidPlaytestPlanError(
                error instanceof Error ? error.message : String(error),
                attempts,
              );
            }
          }
          if (attempts >= MAX_PLAYTEST_PLAN_ATTEMPTS) throw failure;
          text = `${PLAYTEST_PLAN_REMINDER}\n\n${blueprintContext}`;
        }
      } finally {
        await client.session.delete({ sessionID: planningSessionId }).catch(() => undefined);
      }
    },
  });
}
