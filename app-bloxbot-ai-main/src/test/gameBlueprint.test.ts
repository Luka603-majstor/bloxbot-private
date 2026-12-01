import { describe, expect, it } from "vitest";
import { type ExplorerNode, type ExplorerTree, verifyExplorerPath } from "@/lib/explorer";
import {
  gameBlueprintFromMessages,
  gameBlueprintInstruction,
  gameGenreAcceptanceChecks,
  hideGameBlueprintMarkup,
  parseGameBlueprint,
  shouldRequestGameBlueprint,
} from "@/lib/gameBlueprint";
import type { Message, Part } from "@/lib/opencode/types";
import type { MessageWithParts } from "@/types";

const BLUEPRINT = {
  coreGameplayLoop: "Explore, collect, upgrade, repeat.",
  zones: [
    {
      id: "hub",
      name: "Central hub",
      description: "A safe area with routes to each challenge.",
      bounds: {
        min: { x: -40, y: 0, z: -40 },
        max: { x: 40, y: 30, z: 40 },
      },
    },
  ],
  playerRoutes: [
    {
      id: "hub-to-cave",
      name: "Cave route",
      from: "Central hub",
      to: "Crystal cave",
      waypoints: [{ x: 0, y: 4, z: 0 }],
    },
  ],
  dependencies: [
    {
      assetId: "cave-model",
      dependsOnAssetIds: ["cave-script"],
      reason: "Script controls the cave.",
    },
  ],
  visualRequirements: ["Use cool blue light and readable silhouettes."],
  assetList: [
    {
      id: "cave-model",
      name: "Crystal cave",
      className: "Model",
      path: "Workspace.CrystalCave",
      task: "Build cave",
    },
    {
      id: "cave-script",
      name: "Cave controller",
      className: "Script",
      path: "ServerScriptService.CaveController",
      task: "Build cave",
    },
  ],
  acceptanceCriteria: [
    {
      id: "assets-exist",
      description: "Cave model and controller exist at their target paths.",
      verification: "studio",
      assetIds: ["cave-model", "cave-script"],
    },
    {
      id: "route-playable",
      description: "Players can safely reach the cave from the hub.",
      verification: "playtest",
      assetIds: ["cave-model"],
    },
  ],
};

function message(role: "user" | "assistant", text: string, created: number): MessageWithParts {
  return {
    info: { role, time: { created } } as Message,
    parts: [{ type: "text", text } as Part],
  };
}

describe("game blueprint", () => {
  it("accepts a bounded blueprint and rejects invalid geometry and references", () => {
    const parsed = parseGameBlueprint(BLUEPRINT);
    expect(parsed).not.toBeNull();
    expect(parsed?.coreGameplayLoop).toBe("Explore, collect, upgrade, repeat.");
    expect(parsed?.zones[0]?.bounds).toEqual({
      min: { x: -40, y: 0, z: -40 },
      max: { x: 40, y: 30, z: 40 },
    });
    expect(parsed?.assetList[0]?.path).toBe("Workspace.CrystalCave");
    expect(
      parseGameBlueprint({
        ...BLUEPRINT,
        zones: [
          {
            ...BLUEPRINT.zones[0],
            bounds: {
              min: { x: 1, y: 0, z: 0 },
              max: { x: 0, y: 0, z: 0 },
            },
          },
        ],
      }),
    ).toBeNull();
    expect(
      parseGameBlueprint({
        ...BLUEPRINT,
        acceptanceCriteria: [{ ...BLUEPRINT.acceptanceCriteria[0], assetIds: ["missing"] }],
      }),
    ).toBeNull();
  });

  it("extracts a blueprint from the current assistant turn and hides its markup", () => {
    const source = `<bloxbot-blueprint>${JSON.stringify(BLUEPRINT)}</bloxbot-blueprint>`;
    const messages = [
      message(
        "assistant",
        `<bloxbot-blueprint>${JSON.stringify(BLUEPRINT)}</bloxbot-blueprint>`,
        1,
      ),
      message("user", "Build the cave", 2),
      message("assistant", `The plan is ready.\n${source}`, 3),
    ];

    expect(gameBlueprintFromMessages(messages, 2)?.assetList).toHaveLength(2);
    expect(gameBlueprintFromMessages(messages, 4)).toBeNull();
    expect(hideGameBlueprintMarkup(`Visible\n${source}`)).toBe("Visible");
    expect(hideGameBlueprintMarkup("Visible\n<bloxbot-blueprint>{")).toBe("Visible");
  });

  it("requests a blueprint only for complex game-building prompts", () => {
    expect(shouldRequestGameBlueprint("What is a Roblox RemoteEvent?")).toBe(false);
    expect(shouldRequestGameBlueprint("Create a single Part in Workspace.")).toBe(false);
    expect(
      shouldRequestGameBlueprint("Build a complete multiplayer game with zones and progression."),
    ).toBe(true);
    expect(
      shouldRequestGameBlueprint("Design a map with several connected regions and routes."),
    ).toBe(true);
  });

  it("adds only the applicable genre acceptance checks", () => {
    expect(gameGenreAcceptanceChecks("Build a round-based arena")).toEqual([
      {
        genre: "round-based",
        checks: expect.arrayContaining([expect.stringContaining("intermission")]),
      },
    ]);
    expect(gameGenreAcceptanceChecks("Create a simulator and tycoon")).toHaveLength(2);
    expect(gameBlueprintInstruction("Build a polished obby")).toContain("checkpoint activation");
    expect(gameBlueprintInstruction("Build a puzzle platformer")).not.toContain("quest start");
  });

  it("verifies only exact, unique paths with matching classes from the current tree", () => {
    const script: ExplorerNode = {
      id: "ServerScriptService.CaveController",
      name: "CaveController",
      className: "Script",
      path: "ServerScriptService.CaveController",
      hasChildren: false,
      children: [],
    };
    const service: ExplorerNode = {
      id: "ServerScriptService",
      name: "ServerScriptService",
      className: "ServerScriptService",
      path: "ServerScriptService",
      hasChildren: true,
      children: [script],
    };
    const tree: ExplorerTree = {
      placeName: "Test place",
      roots: [service],
      byId: new Map([
        [service.id as string, service],
        [script.id as string, script],
      ]),
    };

    expect(
      verifyExplorerPath(tree, "game.ServerScriptService.CaveController", "Script").verified,
    ).toBe(true);
    expect(
      verifyExplorerPath(tree, "ServerScriptService.CaveController", "LocalScript"),
    ).toMatchObject({
      verified: false,
      reason: "Expected LocalScript, found Script.",
    });
    expect(verifyExplorerPath(tree, "Workspace.Missing", "Model").reason).toBe(
      "Path not found in Studio.",
    );
    expect(verifyExplorerPath(null, "Workspace.Missing", "Model").reason).toContain(
      "not synchronized",
    );
    expect(
      verifyExplorerPath(
        {
          ...tree,
          roots: [
            {
              ...service,
              children: [{ ...script, occurrences: 2 }],
            },
          ],
        },
        "ServerScriptService.CaveController",
        "Script",
      ).reason,
    ).toBe("Path is ambiguous in Studio.");
  });
});
