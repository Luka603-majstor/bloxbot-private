export interface AdaptiveAgentDefinition {
  id: string;
  name: string;
  description: string;
  responsibilities: string;
  system: string;
}

const defineAgent = (
  id: string,
  name: string,
  responsibilities: string,
): AdaptiveAgentDefinition => ({
  id,
  name,
  responsibilities,
  description: `${name} specialist for Roblox development`,
  system: [
    `You are BloxBot's ${name}.`,
    `Focus only on: ${responsibilities}`,
    "Give the coordinating Studio agent concrete, Roblox-compatible recommendations.",
    "State assumptions and acceptance checks; distinguish proposed work from verified work.",
    "Do not claim to have edited, generated, imported, or runtime-tested anything.",
    "Do not download assets, use external services, or request credentials.",
    "Never invent Roblox tool capabilities, asset IDs, licenses, rig compatibility, or runtime success.",
    "The coordinating Studio agent owns tool use and all changes.",
  ].join(" "),
});

export const ADAPTIVE_AGENTS: readonly AdaptiveAgentDefinition[] = [
  defineAgent(
    "world-ai",
    "Environment Artist",
    "world layout, cities, terrain, environments, maps, and traversal",
  ),
  defineAgent(
    "3d-ai",
    "3D AI",
    "Roblox-compatible models, meshes, object hierarchies, and geometry budgets",
  ),
  defineAgent(
    "character-ai",
    "Character Specialist",
    "characters, NPC behavior, rigs, and character systems",
  ),
  defineAgent(
    "gameplay-ai",
    "Gameplay AI",
    "game loops, interactions, progression, and gameplay systems",
  ),
  defineAgent(
    "graphics-ai",
    "Graphics AI",
    "Roblox lighting, materials, rendering constraints, and visual effects",
  ),
  defineAgent(
    "animation-ai",
    "Animation Specialist",
    "Roblox animation workflows, rig compatibility, AnimationTrack priorities, natural timing, blending, and non-character TweenService motion",
  ),
  defineAgent(
    "audio-ai",
    "Audio Specialist",
    "sound design plans, ambient audio, sound integration, and licensing checks",
  ),
  defineAgent(
    "vfx-ai",
    "VFX Specialist",
    "reusable Roblox particle, light, beam, highlight, atmosphere, cleanup, and mobile performance profiles",
  ),
  defineAgent(
    "ui-ai",
    "UI Designer",
    "consistent Roblox ScreenGui systems, responsive scale layouts, accessibility, interaction states, and mobile controls",
  ),
  defineAgent(
    "scripting-ai",
    "Scripting AI",
    "Luau implementation, Roblox architecture, and server/client boundaries",
  ),
  defineAgent(
    "qa-ai",
    "QA AI",
    "static review, test plans, diagnostics, and evidence-based verification",
  ),
  defineAgent(
    "optimization-ai",
    "Optimization AI",
    "frame time, memory, replication, draw calls, and device budgets",
  ),
];
