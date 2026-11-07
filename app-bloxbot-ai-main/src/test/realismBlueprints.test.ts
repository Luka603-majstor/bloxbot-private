import { describe, expect, it } from "vitest";
import { MAX_REALISM_CONTEXT_CHARS, realismBlueprintsForRequest } from "@/blueprints";
import {
  isPbrAssetUri,
  PBR_MAPS,
  parsePbrSurfaceAppearanceSpec,
} from "@/blueprints/assets/pbrSurfaceAppearance";

describe("realism build guides", () => {
  it("adds only the vehicle guidance for a realistic vehicle build", () => {
    const context = realismBlueprintsForRequest("Build an ultra-realistic vehicle");

    expect(context).toContain("RAYCAST VEHICLE PHYSICS");
    expect(context).not.toContain("PROCEDURAL CHARACTER IK");
    expect(context).toContain("NEXT-GEN PBR MATERIALS");
  });

  it("adds relevant systems for a realistic game and bounds the context", () => {
    const context = realismBlueprintsForRequest("Create a realistic Roblox game from scratch");

    expect(context).toContain("PROCEDURAL CHARACTER IK");
    expect(context).toContain("NEXT-GEN PBR MATERIALS");
    expect(context.length).toBeLessThanOrEqual(MAX_REALISM_CONTEXT_CHARS);
  });

  it("does not add realism guidance to non-build or non-realism messages", () => {
    expect(realismBlueprintsForRequest("What makes realistic lighting?")).toBe("");
    expect(realismBlueprintsForRequest("Build a racing game")).toBe("");
  });

  it("accepts only numeric Roblox asset IDs", () => {
    expect(isPbrAssetUri("rbxassetid://12345")).toBe(true);
    expect(isPbrAssetUri("https://example.com/texture.png")).toBe(false);
    expect(isPbrAssetUri("rbxassetid://not-a-number")).toBe(false);
  });

  it("parses exactly four valid PBR maps and rejects malformed manifests", () => {
    const manifest = {
      meshPartPath: " game.Workspace.Rock ",
      maps: Object.fromEntries(PBR_MAPS.map((map, index) => [map, `rbxassetid://${index + 1}`])),
    };

    expect(parsePbrSurfaceAppearanceSpec(manifest)).toEqual({
      meshPartPath: "game.Workspace.Rock",
      maps: {
        ColorMap: "rbxassetid://1",
        NormalMap: "rbxassetid://2",
        RoughnessMap: "rbxassetid://3",
        MetalnessMap: "rbxassetid://4",
      },
    });
    expect(
      parsePbrSurfaceAppearanceSpec({
        ...manifest,
        maps: { ...manifest.maps, ExtraMap: "rbxassetid://5" },
      }),
    ).toBeNull();
    expect(
      parsePbrSurfaceAppearanceSpec({
        ...manifest,
        maps: { ...manifest.maps, NormalMap: "https://example.com/normal.png" },
      }),
    ).toBeNull();
  });
});
