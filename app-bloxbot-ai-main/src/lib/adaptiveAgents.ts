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
    "The coordinating Studio agent owns tool use and all changes.",
  ].join(" "),
});

export const ADAPTIVE_AGENTS: readonly AdaptiveAgentDefinition[] = [
  defineAgent(
    "world-ai",
    "World AI",
    "world layout, cities, terrain, environments, maps, and traversal",
  ),
  defineAgent(
    "3d-ai",
    "3D AI",
    "Roblox-compatible models, meshes, object hierarchies, and geometry budgets",
  ),
  defineAgent(
    "character-ai",
    "Character AI",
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
    "Animation AI",
    "Roblox animation, movement, rigs, and procedural motion",
  ),
  defineAgent(
    "audio-ai",
    "Audio AI",
    "sound design plans, ambient audio, sound integration, and licensing checks",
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
