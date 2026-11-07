import { PROCEDURAL_IK_BLUEPRINT } from "@/blueprints/animation/proceduralIK";
import { PBR_SURFACE_APPEARANCE_BLUEPRINT } from "@/blueprints/assets/pbrSurfaceAppearance";
import { RAYCAST_VEHICLE_BLUEPRINT } from "@/blueprints/physics/raycastVehicle";

const BUILD_ACTION =
  /\b(build|create|make|design|implement|develop|generate|upgrade|turn|transform)\b/i;
const REALISM_REQUEST =
  /\b(ultra[\s-]?realistic|realistic|photorealistic|next[\s-]?gen|aaa(?:\+)?|cinematic|high[\s-]?fidelity)\b/i;
const VEHICLE_TOPIC = /\b(vehicle|car|truck|bus|motorcycle|racing|race car|suspension|tire)\b/i;
const CHARACTER_TOPIC =
  /\b(character|humanoid|animation|animated|locomotion|walk cycle|foot|feet|ik\b|inverse kinematics|rig)\b/i;
const GAME_TOPIC = /\b(game|roblox|map|world|level|experience|gameplay|from scratch)\b/i;
const ASSET_TOPIC =
  /\b(asset|mesh|model|material|texture|surfaceappearance|pbr|environment|terrain)\b/i;

export const MAX_REALISM_CONTEXT_CHARS = 9_000;

export function realismBlueprintsForRequest(userText: string): string {
  if (!BUILD_ACTION.test(userText) || !REALISM_REQUEST.test(userText)) return "";

  const broadRealisticGame = GAME_TOPIC.test(userText);
  const vehicle = VEHICLE_TOPIC.test(userText);
  const character = CHARACTER_TOPIC.test(userText);
  const assets = ASSET_TOPIC.test(userText);
  const includeVehicle =
    vehicle || (broadRealisticGame && /\b(physics|driving|vehicle)\b/i.test(userText));
  const includeAnimation = character || broadRealisticGame;
  const includePbr = assets || broadRealisticGame || vehicle || character;
  const sections = [
    "REALISM BUILD GUIDANCE (apply only relevant systems; Roblox-supported capabilities only)",
    "Use the selected model's available reasoning effort deeply for scale, dependencies, physics budgets, and validation; do not silently change the user's model/variant. Make one deliberate design pass in this response, then implement incrementally with the existing task checklist. Do not launch hidden planner calls, add unrelated systems, or claim a visual/physics result was verified without Studio or playtest evidence. Prefer measured, tunable systems over inflated adjectives; preserve performance budgets and user assets.",
    ...(includeVehicle ? [RAYCAST_VEHICLE_BLUEPRINT] : []),
    ...(includeAnimation ? [PROCEDURAL_IK_BLUEPRINT] : []),
    ...(includePbr ? [PBR_SURFACE_APPEARANCE_BLUEPRINT] : []),
  ];
  const context = sections.join("\n\n");
  return context.length <= MAX_REALISM_CONTEXT_CHARS ? context : "";
}
