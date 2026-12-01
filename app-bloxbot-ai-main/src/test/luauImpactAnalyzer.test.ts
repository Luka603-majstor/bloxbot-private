import { describe, expect, it } from "vitest";
import {
  analyzeLuauImpactTool,
  LUAU_IMPACT_ANALYSIS_TOOL_NAME,
  luauImpactAnalysisTool,
} from "../../electron/visual-engine/LuauImpactAnalyzer";

function parseResult(result: ReturnType<typeof analyzeLuauImpactTool>) {
  const text = result.content.find((part) => part.type === "text");
  if (!text || text.type !== "text") throw new Error("Missing Luau analysis output.");
  return JSON.parse(text.text) as {
    analysisType: string;
    scripts: Array<{
      path: string;
      dependsOn: Array<{ moduleName: string | null; resolvedCandidates: string[] }>;
      services: string[];
      remoteApis: Array<{ api: string; line: number }>;
      declaredFunctions: Array<{ name: string; line: number }>;
    }>;
    focus: Array<{ path: string; candidateConsumers: Array<{ path: string }> }>;
    multiplayerSecurityReview: {
      scripts: Array<{
        path: string;
        runtime: string;
        serverRemoteHandlers: Array<{
          line: number;
          evidence: {
            inputValidation: boolean;
            authorization: boolean;
            rateLimiting: boolean;
          };
        }>;
        persistenceCalls: Array<{
          api: string;
          retryOrErrorHandlingCandidate: boolean;
        }>;
        clientRemoteCalls: Array<{ api: string; line: number }>;
      }>;
      limitations: string[];
    };
    limitations: string[];
  };
}

describe("Luau impact analysis tool", () => {
  it("reports candidate module consumers and code relationships without executing source", () => {
    const result = parseResult(
      analyzeLuauImpactTool({
        focus_paths: ["game.ReplicatedStorage.Config"],
        scripts: [
          {
            path: "game.ReplicatedStorage.Config",
            source: "-- require(script.Parent.Fake)\nreturn { RoundLength = 60 }",
          },
          {
            path: "game.ServerScriptService.RoundService",
            source: [
              'local Players = game:GetService("Players")',
              "local Config = require(script.Parent.Parent.ReplicatedStorage.Config)",
              "local function startRound() end",
              "RoundEvent.OnServerEvent:Connect(function(player) end)",
              'local comment = "-- require(script.Parent.Fake)"',
            ].join("\n"),
          },
        ],
      }),
    );

    expect(luauImpactAnalysisTool.name).toBe(LUAU_IMPACT_ANALYSIS_TOOL_NAME);
    expect(result.analysisType).toBe("bounded_static_candidate_analysis");
    expect(result.scripts[1]).toMatchObject({
      services: ["Players"],
      dependsOn: [{ moduleName: "Config", resolvedCandidates: ["game.ReplicatedStorage.Config"] }],
      remoteApis: [{ api: "OnServerEvent", line: 4 }],
      declaredFunctions: [{ name: "startRound", line: 3 }],
    });
    expect(result.focus[0]?.candidateConsumers).toEqual([
      { path: "game.ServerScriptService.RoundService", evidence: expect.any(Array) },
    ]);
    expect(result.limitations.join(" ")).toContain("never executed");
  });

  it("rejects duplicate paths, unknown focus paths, and excessive source", () => {
    const base = [{ path: "ReplicatedStorage.Module", source: "return {}" }];
    expect(
      analyzeLuauImpactTool({
        scripts: [...base, { path: "ReplicatedStorage.Module", source: "return {}" }],
      }),
    ).toMatchObject({ isError: true });
    expect(
      analyzeLuauImpactTool({
        scripts: base,
        focus_paths: ["ServerScriptService.Missing"],
      }),
    ).toMatchObject({ isError: true });
    expect(
      analyzeLuauImpactTool({
        scripts: [{ path: "ReplicatedStorage.Module", source: "x".repeat(250_001) }],
      }),
    ).toMatchObject({ isError: true });
  });

  it("limits the default impact focus when more scripts are supplied than focus slots", () => {
    const scripts = Array.from({ length: 21 }, (_, index) => ({
      path: `ReplicatedStorage.Module${index}`,
      source: "return {}",
    }));
    const result = parseResult(analyzeLuauImpactTool({ scripts }));
    expect(result.focus).toHaveLength(20);
  });

  it("reports candidate server remote checks, client calls, and persistence risks without claiming safety", () => {
    const result = parseResult(
      analyzeLuauImpactTool({
        scripts: [
          {
            path: "game.ServerScriptService.PurchaseService",
            source: [
              "PurchaseEvent.OnServerEvent:Connect(function(player, amount)",
              "  grantPurchase(player, amount)",
              "end)",
              'Store:SetAsync("coins_" .. player.UserId, amount)',
            ].join("\n"),
          },
          {
            path: "game.StarterPlayer.StarterPlayerScripts.ShopClient",
            source: "PurchaseEvent:FireServer(amount)",
          },
        ],
      }),
    );

    expect(result.multiplayerSecurityReview.scripts).toEqual([
      {
        path: "game.ServerScriptService.PurchaseService",
        runtime: "server_candidate",
        serverRemoteHandlers: [
          {
            api: "OnServerEvent",
            line: 1,
            evidence: {
              inputValidation: false,
              authorization: false,
              rateLimiting: false,
            },
          },
        ],
        persistenceCalls: [{ api: "SetAsync", line: 4, retryOrErrorHandlingCandidate: false }],
        clientRemoteCalls: [],
      },
      {
        path: "game.StarterPlayer.StarterPlayerScripts.ShopClient",
        runtime: "client_candidate",
        serverRemoteHandlers: [],
        persistenceCalls: [],
        clientRemoteCalls: [{ api: "FireServer", line: 1 }],
      },
    ]);
    expect(result.multiplayerSecurityReview.limitations.join(" ")).toContain(
      "not proof of an exploitable vulnerability",
    );
  });
});
