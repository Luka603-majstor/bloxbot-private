export const PBR_MAPS = ["ColorMap", "NormalMap", "RoughnessMap", "MetalnessMap"] as const;

export type PbrMapName = (typeof PBR_MAPS)[number];

export interface PbrSurfaceAppearanceSpec {
  meshPartPath: string;
  maps: Record<PbrMapName, string>;
}

export const PBR_SURFACE_APPEARANCE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["meshPartPath", "maps"],
  properties: {
    meshPartPath: { type: "string", minLength: 1, maxLength: 512 },
    maps: {
      type: "object",
      additionalProperties: false,
      required: [...PBR_MAPS],
      properties: Object.fromEntries(
        PBR_MAPS.map((name) => [name, { type: "string", pattern: "^rbxassetid://[0-9]+$" }]),
      ),
    },
  },
} as const;

export function isPbrAssetUri(value: string): boolean {
  return /^rbxassetid:\/\/\d+$/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parsePbrSurfaceAppearanceSpec(value: unknown): PbrSurfaceAppearanceSpec | null {
  if (!isRecord(value)) return null;
  const record = value;
  const meshPartPath = record.meshPartPath;
  const maps = record.maps;
  if (
    typeof meshPartPath !== "string" ||
    !meshPartPath.trim() ||
    meshPartPath.length > 512 ||
    !isRecord(maps)
  ) {
    return null;
  }
  const mapValues = maps;
  if (
    Object.keys(mapValues).length !== PBR_MAPS.length ||
    PBR_MAPS.some((map) => typeof mapValues[map] !== "string")
  ) {
    return null;
  }
  const ColorMap = mapValues.ColorMap;
  const NormalMap = mapValues.NormalMap;
  const RoughnessMap = mapValues.RoughnessMap;
  const MetalnessMap = mapValues.MetalnessMap;
  if (
    typeof ColorMap !== "string" ||
    typeof NormalMap !== "string" ||
    typeof RoughnessMap !== "string" ||
    typeof MetalnessMap !== "string" ||
    !isPbrAssetUri(ColorMap) ||
    !isPbrAssetUri(NormalMap) ||
    !isPbrAssetUri(RoughnessMap) ||
    !isPbrAssetUri(MetalnessMap)
  ) {
    return null;
  }
  return {
    meshPartPath: meshPartPath.trim(),
    maps: { ColorMap, NormalMap, RoughnessMap, MetalnessMap },
  };
}

export const PBR_SURFACE_APPEARANCE_BLUEPRINT = `
NEXT-GEN PBR MATERIALS (use for realistic MeshParts when map assets are available)
- For each target MeshPart, create or reuse exactly one child SurfaceAppearance and assign the four maps independently: ColorMap (albedo/base color), NormalMap (tangent-space normal), RoughnessMap (linear roughness), MetalnessMap (linear metalness). Emit a manifest with meshPartPath and maps.{ColorMap,NormalMap,RoughnessMap,MetalnessMap}; validate the target is a MeshPart before attaching.
- Manifest shape: {"meshPartPath":"game.Workspace.Asset","maps":{"ColorMap":"rbxassetid://<real-id>","NormalMap":"rbxassetid://<real-id>","RoughnessMap":"rbxassetid://<real-id>","MetalnessMap":"rbxassetid://<real-id>"}}. Use the same explicit four-field schema in the task breakdown; each map URI must be checked before assignment.
- Map values must be real Roblox rbxassetid://<numeric-id> assets supplied by the user or already present in the project. Never invent IDs, use arbitrary web URLs, or claim a texture was uploaded/generated if no asset-import tool or supplied ID exists. If maps are unavailable, report the exact missing inputs and leave the material explicitly pending; do not make up a fake PBR pass. Keep a conservative material/color fallback and explain it.
- SurfaceAppearance supports texture maps, not automatic physical geometry, displacement, or unlimited shader features. Keep mesh topology, texture scale, UVs, normal-map tangent basis, color-space (albedo sRGB; roughness/metalness linear), tiling, and Roblox texture-size/budget constraints in mind. Avoid baking lighting/shadows into albedo; use plausible roughness/metalness for each material.
- Do not overwrite an existing SurfaceAppearance or other authored material silently. Inspect first, preserve unrelated properties, then update only intended map fields. Keep shared maps reusable and name assets/materials clearly. Validate all four assigned asset URIs and verify the child appears under the intended MeshPart in Explorer.
- For generated 3D geometry, specify silhouette, scale, topology/detail budget, UV/material separation, collision proxy, and hierarchy before building. Prefer a few coherent, optimized meshes over piles of tiny parts; use Roblox-supported MeshParts and imported assets only when available. Do not promise Unreal-only features such as Nanite, Lumen, or custom shaders in Roblox.
`.trim();
