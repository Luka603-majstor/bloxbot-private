import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

export const VISUAL_PRODUCTION_PLANNING_TOOL_NAME = "bloxbot_plan_visual_production";

export const VISUAL_PRODUCTION_SYSTEMS = ["animation", "vfx", "audio", "ui"] as const;
export type VisualProductionSystem = (typeof VISUAL_PRODUCTION_SYSTEMS)[number];
export const VISUAL_PRODUCTION_PLATFORMS = ["desktop", "mobile", "tablet"] as const;
export type VisualProductionPlatform = (typeof VISUAL_PRODUCTION_PLATFORMS)[number];

export type AnimationTarget =
  | "character"
  | "npc"
  | "object"
  | "environment"
  | "ui"
  | "gameplay"
  | "cinematic";

export interface GameVisualStyle {
  id: "modern" | "european" | "nature" | "cinematic" | "neon";
  name: string;
  palette: {
    primary: string;
    secondary: string;
    accent: string;
    surface: string;
    surfaceRaised: string;
    text: string;
    textMuted: string;
    success: string;
    warning: string;
    danger: string;
  };
  typography: {
    display: "GothamBold" | "GothamMedium";
    body: "Gotham" | "GothamMedium";
    hierarchy: ["display", "heading", "body", "caption"];
  };
  spacingScale: [number, number, number, number, number, number];
  cornerRadius: { small: number; medium: number; large: number; pill: number };
  world: {
    lighting: string;
    materials: string[];
    atmosphere: string;
  };
  motion: {
    transitionSeconds: { quick: number; standard: number; emphasis: number };
    easing: "Quad" | "Sine" | "Cubic";
    reducedMotionSupported: true;
    avoidPerFrameLoops: true;
  };
}

export interface AnimationProductionSpec {
  targets: AnimationTarget[];
  actions: Array<{
    action: string;
    looped: boolean;
    priority: "Core" | "Idle" | "Movement" | "Action" | "Action2" | "Action3";
    fadeInSeconds: number;
    searchQuery: string;
    assetId: null;
  }>;
  rigValidation: string[];
  movementGuidelines: string[];
  blender: {
    connected: boolean;
    animationTools: string[];
    exportTools: string[];
    guidance: string;
  };
}

export interface VfxProductionSpec {
  profiles: Array<{
    name: string;
    purpose: string;
    maximumRate: number;
    lifetimeSeconds: [number, number];
    maximumDurationSeconds: number;
    cleanup: "Debris" | "destroy-on-completion" | "persistent-with-owner";
    textureAssetId: null;
  }>;
  budgets: {
    maximumConcurrentEmitters: number;
    maximumContinuousDurationSeconds: number;
    requireDistanceOrScreenVisibilityGating: true;
  };
  guidance: string[];
}

export interface AudioProductionSpec {
  profiles: Array<{
    name: string;
    purpose: string;
    searchQuery: string;
    assetId: null;
    looped: boolean;
    volume: number;
    spatial: boolean;
    maxRollOffDistance: number;
    licenseCheckRequired: true;
  }>;
  guidance: string[];
}

export interface UiProductionSpec {
  components: Array<{
    name: string;
    layout: string;
    responsiveRules: string[];
    requiredInstances: readonly string[];
  }>;
  tokens: {
    palette: GameVisualStyle["palette"];
    typography: GameVisualStyle["typography"];
    spacingScale: GameVisualStyle["spacingScale"];
    cornerRadius: GameVisualStyle["cornerRadius"];
  };
  guidance: string[];
}

export interface VisualProductionPlan {
  version: 1;
  prompt: string;
  platforms: VisualProductionPlatform[];
  style: GameVisualStyle;
  capabilities: {
    availableTools: string[];
    assetSearch: boolean;
    assetInsertion: boolean;
    luauExecution: boolean;
    playtest: boolean;
    consoleInspection: boolean;
    blenderTools: string[];
    blenderAnimationTools: string[];
    blenderExportTools: string[];
  };
  animation: AnimationProductionSpec | null;
  vfx: VfxProductionSpec | null;
  audio: AudioProductionSpec | null;
  ui: UiProductionSpec | null;
  specialistWorkflow: {
    mode: "bounded-subagents-if-available" | "primary-agent-only";
    maxConcurrent: 1;
    tasks: Array<{
      agentId: "animation-ai" | "vfx-ai" | "audio-ai" | "ui-ai" | "world-ai" | "character-ai";
      objective: string;
      acceptanceChecks: string[];
    }>;
  };
  verification: string[];
  safety: string[];
}

const STYLE_PROFILES: Record<GameVisualStyle["id"], GameVisualStyle> = {
  modern: {
    id: "modern",
    name: "Clean contemporary",
    palette: {
      primary: "#2563EB",
      secondary: "#0F766E",
      accent: "#F59E0B",
      surface: "#111827",
      surfaceRaised: "#1F2937",
      text: "#F9FAFB",
      textMuted: "#9CA3AF",
      success: "#22C55E",
      warning: "#F59E0B",
      danger: "#EF4444",
    },
    typography: { display: "GothamBold", body: "Gotham", hierarchy: ["display", "heading", "body", "caption"] },
    spacingScale: [4, 8, 12, 16, 24, 32],
    cornerRadius: { small: 4, medium: 8, large: 14, pill: 999 },
    world: {
      lighting: "Soft neutral daylight, balanced contrast, readable character silhouettes.",
      materials: ["matte painted surfaces", "brushed metal accents", "restrained glass"],
      atmosphere: "Clear, calm, legible, with a limited warm accent.",
    },
    motion: {
      transitionSeconds: { quick: 0.12, standard: 0.22, emphasis: 0.36 },
      easing: "Quad",
      reducedMotionSupported: true,
      avoidPerFrameLoops: true,
    },
  },
  european: {
    id: "european",
    name: "Warm European streetscape",
    palette: {
      primary: "#315A76",
      secondary: "#52796F",
      accent: "#C96A4A",
      surface: "#20242A",
      surfaceRaised: "#30343B",
      text: "#F4EFE7",
      textMuted: "#B8B0A5",
      success: "#6A9B70",
      warning: "#D59A46",
      danger: "#C95A56",
    },
    typography: { display: "GothamBold", body: "Gotham", hierarchy: ["display", "heading", "body", "caption"] },
    spacingScale: [4, 8, 12, 16, 24, 32],
    cornerRadius: { small: 4, medium: 8, large: 12, pill: 999 },
    world: {
      lighting: "Soft golden daylight with warm bounce and natural shadow contrast.",
      materials: ["aged plaster", "stone", "brick", "muted timber", "weathered metal"],
      atmosphere: "Lived-in and inviting; avoid uniform facades and oversaturated accents.",
    },
    motion: {
      transitionSeconds: { quick: 0.14, standard: 0.24, emphasis: 0.4 },
      easing: "Sine",
      reducedMotionSupported: true,
      avoidPerFrameLoops: true,
    },
  },
  nature: {
    id: "nature",
    name: "Natural and grounded",
    palette: {
      primary: "#406B4E",
      secondary: "#8C6B45",
      accent: "#D9A441",
      surface: "#18231D",
      surfaceRaised: "#26352C",
      text: "#F3F4E9",
      textMuted: "#AEB8A8",
      success: "#76A86E",
      warning: "#D9A441",
      danger: "#C96C56",
    },
    typography: { display: "GothamBold", body: "Gotham", hierarchy: ["display", "heading", "body", "caption"] },
    spacingScale: [4, 8, 12, 16, 24, 32],
    cornerRadius: { small: 5, medium: 9, large: 14, pill: 999 },
    world: {
      lighting: "Dappled, soft daylight with gentle atmosphere and readable paths.",
      materials: ["varied foliage", "soil", "weathered timber", "natural stone"],
      atmosphere: "Layered depth and controlled variation; keep gameplay landmarks legible.",
    },
    motion: {
      transitionSeconds: { quick: 0.16, standard: 0.28, emphasis: 0.44 },
      easing: "Sine",
      reducedMotionSupported: true,
      avoidPerFrameLoops: true,
    },
  },
  cinematic: {
    id: "cinematic",
    name: "Cinematic neutral",
    palette: {
      primary: "#56718C",
      secondary: "#56666F",
      accent: "#D7A36A",
      surface: "#161B22",
      surfaceRaised: "#252C35",
      text: "#F2F1EC",
      textMuted: "#A7AFB8",
      success: "#71A083",
      warning: "#D7A36A",
      danger: "#CC6A63",
    },
    typography: { display: "GothamBold", body: "Gotham", hierarchy: ["display", "heading", "body", "caption"] },
    spacingScale: [4, 8, 12, 16, 24, 32],
    cornerRadius: { small: 3, medium: 6, large: 10, pill: 999 },
    world: {
      lighting: "Intentional key/fill balance, soft transitions and controlled highlights.",
      materials: ["matte stone", "darkened metal", "selective glass", "low-gloss paint"],
      atmosphere: "Use restrained depth and color grading without obscuring interaction cues.",
    },
    motion: {
      transitionSeconds: { quick: 0.15, standard: 0.3, emphasis: 0.52 },
      easing: "Sine",
      reducedMotionSupported: true,
      avoidPerFrameLoops: true,
    },
  },
  neon: {
    id: "neon",
    name: "Restrained neon night",
    palette: {
      primary: "#4F7CFF",
      secondary: "#22A699",
      accent: "#DC70D6",
      surface: "#101522",
      surfaceRaised: "#1C2535",
      text: "#F5F7FF",
      textMuted: "#A5B0C4",
      success: "#55C58A",
      warning: "#E5B85C",
      danger: "#F07676",
    },
    typography: { display: "GothamBold", body: "Gotham", hierarchy: ["display", "heading", "body", "caption"] },
    spacingScale: [4, 8, 12, 16, 24, 32],
    cornerRadius: { small: 4, medium: 8, large: 12, pill: 999 },
    world: {
      lighting: "Low-key ambient with a few motivated colored lights and readable faces.",
      materials: ["dark concrete", "painted metal", "selective emissive accents"],
      atmosphere: "Use neon as wayfinding and focal contrast, not as a uniform screen-wide glow.",
    },
    motion: {
      transitionSeconds: { quick: 0.12, standard: 0.22, emphasis: 0.38 },
      easing: "Quad",
      reducedMotionSupported: true,
      avoidPerFrameLoops: true,
    },
  },
};

const UI_COMPONENTS = {
  main_menu: {
    name: "Main menu",
    layout: "Centered scale-based panel with an anchored title and vertically grouped primary actions.",
    requiredInstances: ["ScreenGui", "Frame", "TextLabel", "TextButton", "UIListLayout", "UIPadding", "UICorner", "UIStroke", "UIScale"],
  },
  hud: {
    name: "Gameplay HUD",
    layout: "Corner-anchored scale-based groups with reserved safe-area margins and a compact mobile variant.",
    requiredInstances: ["ScreenGui", "Frame", "TextLabel", "ImageLabel", "UIScale", "UITextSizeConstraint"],
  },
  inventory: {
    name: "Inventory",
    layout: "Responsive panel with UIGridLayout, bounded cells, selected-item state, and a one-column narrow-screen fallback.",
    requiredInstances: ["ScreenGui", "Frame", "ScrollingFrame", "UIGridLayout", "UIPadding", "UICorner", "UIStroke", "UIScale"],
  },
  shop: {
    name: "Shop",
    layout: "Category and item grid with clear price/action hierarchy; never imply a purchase succeeded before the server confirms it.",
    requiredInstances: ["ScreenGui", "Frame", "ScrollingFrame", "UIGridLayout", "TextButton", "UITextSizeConstraint"],
  },
  settings: {
    name: "Settings",
    layout: "Single-column scrollable groups with scale-sized controls and explicit selected/disabled states.",
    requiredInstances: ["ScreenGui", "Frame", "ScrollingFrame", "UIListLayout", "UIPadding", "UIScale"],
  },
  progression: {
    name: "Progression",
    layout: "Scale-based progress summary with a constrained bar and readable current/goal labels.",
    requiredInstances: ["ScreenGui", "Frame", "TextLabel", "UIListLayout", "UICorner", "UIStroke", "UIScale"],
  },
  quests: {
    name: "Quest panel",
    layout: "Stacked objective cards with scroll fallback and stable spacing across aspect ratios.",
    requiredInstances: ["ScreenGui", "Frame", "ScrollingFrame", "UIListLayout", "UIPadding", "UIScale"],
  },
  notifications: {
    name: "Notifications",
    layout: "Safe-area anchored queue with short transitions and a capped number of visible notices.",
    requiredInstances: ["ScreenGui", "Frame", "TextLabel", "UIListLayout", "UICorner", "UIScale"],
  },
  leaderboard: {
    name: "Leaderboard",
    layout: "Column-based rows with scale widths, capped height, and scrolling for small screens.",
    requiredInstances: ["ScreenGui", "Frame", "ScrollingFrame", "UIListLayout", "UIPadding", "UIScale"],
  },
  interaction_prompt: {
    name: "Interaction prompt",
    layout: "World-context prompt mirrored by a centered mobile action button; keep input targets comfortably sized.",
    requiredInstances: ["ScreenGui", "Frame", "TextLabel", "TextButton", "UICorner", "UIScale", "UITextSizeConstraint"],
  },
  loading_screen: {
    name: "Loading screen",
    layout: "Full-screen scale backdrop with progress text and no false completion until loading is confirmed.",
    requiredInstances: ["ScreenGui", "Frame", "TextLabel", "UIGradient", "UIScale"],
  },
  character_panel: {
    name: "Character panel",
    layout: "Portrait and details in a constrained two-column desktop layout that collapses to one column on mobile.",
    requiredInstances: ["ScreenGui", "Frame", "ImageLabel", "TextLabel", "UIAspectRatioConstraint", "UIScale"],
  },
  mobile_controls: {
    name: "Mobile controls",
    layout: "Touch-sized scale anchors that avoid Roblox's default thumbstick/jump controls and device safe areas.",
    requiredInstances: ["ScreenGui", "ImageButton", "TextButton", "UICorner", "UIScale", "UIAspectRatioConstraint"],
  },
} as const;

const AVAILABLE_TOOL_NAMES = [
  "search_asset",
  "insert_asset",
  "generate_avatar",
  "auto_setup_avatar",
  "screen_capture",
  "execute_luau",
  "start_stop_play",
  "get_console_output",
] as const;

export const visualProductionPlanningTool: Tool = {
  name: VISUAL_PRODUCTION_PLANNING_TOOL_NAME,
  description:
    "Create a planning-only, cohesive Roblox animation, VFX, audio, and responsive UI production plan. It uses only live-discovered Studio and Blender tool names, invents no asset IDs, and makes no Studio or Blender changes.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["prompt"],
    properties: {
      prompt: {
        type: "string",
        minLength: 1,
        maxLength: 4000,
        description: "Game concept and requested polish, visual style, and target experience.",
      },
      systems: {
        type: "array",
        uniqueItems: true,
        minItems: 1,
        maxItems: VISUAL_PRODUCTION_SYSTEMS.length,
        items: { type: "string", enum: [...VISUAL_PRODUCTION_SYSTEMS] },
        description: "Optional production systems to plan; defaults to animation, VFX, audio, and UI.",
      },
      platforms: {
        type: "array",
        uniqueItems: true,
        minItems: 1,
        maxItems: VISUAL_PRODUCTION_PLATFORMS.length,
        items: { type: "string", enum: [...VISUAL_PRODUCTION_PLATFORMS] },
        description: "Optional target form factors; defaults to desktop, mobile, and tablet.",
      },
    },
  },
};

function chooseStyle(prompt: string): GameVisualStyle {
  const lower = prompt.toLowerCase();
  const id: GameVisualStyle["id"] =
    /\b(cyberpunk|neon|synthwave|night city)\b/.test(lower)
      ? "neon"
      : /\b(european|village|historic|old town|terracotta)\b/.test(lower)
        ? "european"
        : /\b(forest|nature|wilderness|park|countryside)\b/.test(lower)
          ? "nature"
          : /\b(cinematic|film|story|cutscene)\b/.test(lower)
            ? "cinematic"
            : "modern";
  return STYLE_PROFILES[id];
}

function targetKinds(prompt: string): AnimationTarget[] {
  const lower = prompt.toLowerCase();
  const targets: AnimationTarget[] = [];
  if (/\b(npc|citizen|vendor|enemy|character|avatar|player)\b/.test(lower)) {
    targets.push(/\b(npc|citizen|vendor|enemy)\b/.test(lower) ? "npc" : "character");
  }
  if (/\b(door|gate|platform|elevator|machinery|machine|vehicle|furniture)\b/.test(lower)) {
    targets.push("object");
  }
  if (/\b(wind|foliage|tree|water|weather|rain|snow|leaves|environment)\b/.test(lower)) {
    targets.push("environment");
  }
  if (/\b(menu|hud|interface|ui|button|notification)\b/.test(lower)) targets.push("ui");
  if (/\b(cinematic|camera|cutscene|story)\b/.test(lower)) targets.push("cinematic");
  if (/\b(combat|interaction|gameplay|game|quest|collectible)\b/.test(lower)) targets.push("gameplay");
  return targets.length > 0 ? [...new Set(targets)] : ["gameplay"];
}

function makeAnimationPlan(prompt: string, style: GameVisualStyle, toolNames: Set<string>): AnimationProductionSpec {
  const targets = targetKinds(prompt);
  const lower = prompt.toLowerCase();
  const actions: AnimationProductionSpec["actions"] = [];
  const add = (
    target: AnimationTarget,
    action: string,
    looped: boolean,
    priority: AnimationProductionSpec["actions"][number]["priority"],
  ) => {
    actions.push({
      action,
      looped,
      priority,
      fadeInSeconds: style.motion.transitionSeconds.standard,
      searchQuery: `${target} ${action} Roblox ${target === "character" || target === "npc" ? "R15" : "animation"}`,
      assetId: null,
    });
  };

  for (const target of targets) {
    if (target === "character" || target === "npc") {
      add(target, "idle", true, "Idle");
      add(target, "walk", true, "Movement");
      add(target, "run", true, "Movement");
      add(target, "jump and landing", false, "Action");
      if (/\b(talk|conversation|gesture|emote|sit)\b/.test(lower)) {
        add(target, "conversation gesture", false, "Action");
      }
    } else if (target === "object") {
      add(target, /\b(door|gate)\b/.test(lower) ? "open and close" : "mechanical cycle", false, "Action");
    } else if (target === "environment") {
      add(target, /\b(water|river|ocean|lake)\b/.test(lower) ? "subtle water motion" : "wind-driven movement", true, "Idle");
    } else if (target === "ui") {
      add(target, "focus and activation transition", false, "Action");
    } else if (target === "cinematic") {
      add(target, "camera or character transition", false, "Action2");
    } else {
      add(target, "interaction feedback", false, "Action");
    }
  }

  const blenderTools = [...toolNames].filter((name) => name.startsWith("bloxbot_blender__"));
  const blenderAnimationTools = blenderTools.filter((name) => /animation|rig|action|keyframe/i.test(name));
  const blenderExportTools = blenderTools.filter((name) => /export/i.test(name));
  return {
    targets,
    actions,
    rigValidation: [
      "Use only an Animation instance whose asset ID was returned by search_asset or explicitly supplied by the user; never synthesize an ID.",
      "For Humanoid rigs, inspect Humanoid.RigType and require an Animator under that Humanoid before loading a track.",
      "For AnimationController rigs, require AnimationController.Animator and verify the source skeleton/joints match the target before playing.",
      "Reject incompatible, missing, or unverified assets; do not claim compatibility because an asset name sounds correct.",
      "Set looped state and Enum.AnimationPriority per action; cross-fade with a bounded fade time and stop superseded tracks.",
    ],
    movementGuidelines: [
      "Keep character movement in skeletal animation tracks; reserve TweenService for non-character parts, UI, and authored prop motion.",
      "Use eased TweenInfo or animation tracks with explicit transition and event timing; do not use repeated CFrame teleports or per-object RunService loops.",
      "Keep authoritative gameplay state on the server and cosmetic playback local when replication policy allows.",
      "Honor reduced-motion preferences for UI and cinematic movement.",
    ],
    blender: {
      connected: blenderTools.length > 0,
      animationTools: blenderAnimationTools,
      exportTools: blenderExportTools,
      guidance:
        blenderTools.length === 0
          ? "Blender MCP is not connected; do not assume Blender can create or export animation."
          : blenderAnimationTools.length > 0
            ? "Use only the listed animation/rig tools and their live schemas. Preserve the source rig, inspect the action, and do not claim Roblox import until an actual export/import workflow verifies it."
            : "Blender MCP is connected, but no animation/rig tool is advertised. Do not invent an animation or export tool; use a discovered code tool only for scoped scene work, and do not access files or save/export without an advertised, approved workflow.",
    },
  };
}

function makeVfxPlan(prompt: string): VfxProductionSpec {
  const lower = prompt.toLowerCase();
  const profiles: VfxProductionSpec["profiles"] = [];
  const add = (
    name: string,
    purpose: string,
    maximumRate: number,
    lifetimeSeconds: [number, number],
    maximumDurationSeconds: number,
    cleanup: VfxProductionSpec["profiles"][number]["cleanup"],
  ) => profiles.push({
    name,
    purpose,
    maximumRate,
    lifetimeSeconds,
    maximumDurationSeconds,
    cleanup,
    textureAssetId: null,
  });

  if (/\b(rainy?|stormy?|wet weather)\b/.test(lower)) {
    add("rain", "Localized weather ambience with low-density, camera-near drops.", 18, [0.8, 1.8], 60, "Debris");
  }
  if (/\b(snow|winter|blizzard)\b/.test(lower)) {
    add("snow", "Sparse, slow flakes with capped emission and distance gating.", 10, [2, 4], 60, "Debris");
  }
  if (/\b(forest|leaves|wind|nature|park)\b/.test(lower)) {
    add("wind_leaves", "Subtle local foliage movement or sparse drifting leaves.", 5, [2, 4], 30, "Debris");
  }
  if (/\b(fog|mist|haze)\b/.test(lower)) {
    add("fog_atmosphere", "Prefer Lighting.Atmosphere and bounded post-processing over dense particle fog.", 0, [0, 0], 0, "persistent-with-owner");
  }
  if (/\b(spark|machine|industrial|impact|energy|teleport)\b/.test(lower)) {
    add("impact_sparks", "Short, low-count impact burst; emit on demand rather than continuously.", 0, [0.15, 0.45], 2, "Debris");
  }
  if (/\b(collectibles?|interactions?|quests?|gameplay|game)\b/.test(lower) || profiles.length === 0) {
    add("interaction_feedback", "Brief highlight, small burst, or tween that confirms a real server-authorized interaction.", 0, [0.2, 0.6], 2, "destroy-on-completion");
  }

  return {
    profiles,
    budgets: {
      maximumConcurrentEmitters: 12,
      maximumContinuousDurationSeconds: 60,
      requireDistanceOrScreenVisibilityGating: true,
    },
    guidance: [
      "Use Attachment and ParticleEmitter/Beam/Trail/Highlight/Light instances only for the effect they suit; keep templates under an owned folder.",
      "Require a verified texture from a discovered asset search when the effect needs one; never use a guessed rbxassetid.",
      "Use Debris or explicit owner cleanup, disable emitters before removal, and scope persistent effects to the owning object or zone.",
      "Use TweenService for lighting, color, and size transitions; cap active emitters and avoid a RunService connection per effect.",
      "Prefer client-local cosmetic effects, distance culling, and reduced density on mobile; do not create global post-processing effects without approval.",
    ],
  };
}

function makeAudioPlan(prompt: string): AudioProductionSpec {
  const lower = prompt.toLowerCase();
  const profiles: AudioProductionSpec["profiles"] = [];
  const add = (
    name: string,
    purpose: string,
    searchQuery: string,
    looped: boolean,
    volume: number,
    spatial: boolean,
    maxRollOffDistance: number,
  ) => profiles.push({
    name,
    purpose,
    searchQuery,
    assetId: null,
    looped,
    volume,
    spatial,
    maxRollOffDistance,
    licenseCheckRequired: true,
  });

  if (/\b(forest|woods|wilderness|nature|park)\b/.test(lower)) {
    add("outdoor_forest_ambience", "Quiet outdoor bed with wind and regionally appropriate wildlife.", "forest outdoor ambience wind birds insects loop", true, 0.24, false, 0);
  } else if (/\b(shop|shopping|mall|restaurant|cafe|interior|indoor|office)\b/.test(lower)) {
    add("indoor_ambience", "Soft indoor room tone with restrained activity and no competing speech.", "indoor commercial room tone ambience loop", true, 0.18, false, 0);
  } else if (/\b(street|city|urban|road|traffic)\b/.test(lower)) {
    add("street_ambience", "Distant, low-level traffic and city bed; keep dialogue and cues intelligible.", "city street traffic ambience distant loop", true, 0.2, false, 0);
  } else {
    add("environment_ambience", "Scene-matched low-level ambience that changes at indoor/outdoor boundaries.", "environmental ambience scene appropriate loop", true, 0.2, false, 0);
  }
  if (/\b(character|npc|player|walk|run|footstep)\b/.test(lower)) {
    add("footsteps", "Surface-matched, non-looping footstep cues attached to the character or ground contact.", "Roblox footsteps surface material short sound", false, 0.35, true, 45);
  }
  if (/\b(door|gate|machine|interaction|button|collectible|game)\b/.test(lower)) {
    add("interaction_cue", "Short spatial or UI response tied to confirmed interaction, with single-shot cleanup.", "Roblox interaction mechanical click confirmation sound", false, 0.35, true, 35);
  }
  if (/\b(menu|hud|interface|ui|notification)\b/.test(lower)) {
    add("ui_feedback", "Short non-spatial UI cue with restrained volume and an explicit mute path.", "Roblox UI navigation confirm notification sound", false, 0.18, false, 0);
  }
  if (/\b(music|score|theme)\b/.test(lower)) {
    add("licensed_music", "Optional music only after source license and Roblox use rights are verified.", "licensed instrumental game music scene mood", true, 0.12, false, 0);
  }

  return {
    profiles,
    guidance: [
      "Search only when search_asset is advertised; confirm the returned asset ID, type, availability, and license before insertion or playback.",
      "Set SoundGroup routing, a scene-appropriate volume, Looping, RollOffMode, and min/max rolloff distances for spatial sources.",
      "Parent environmental loops to the correct zone and stop or cross-fade them on confirmed zone changes; clean up one-shots on Ended with a bounded Debris fallback.",
      "Do not claim a sound works until Studio confirms load/play and get_console_output shows no relevant failure.",
      "Never invent IDs, bypass moderation, or use unlicensed music; keep ambience below dialogue and gameplay cues.",
    ],
  };
}

function selectedUiComponents(prompt: string): UiProductionSpec["components"] {
  const lower = prompt.toLowerCase();
  const selected = new Set<keyof typeof UI_COMPONENTS>(["main_menu", "hud", "notifications", "interaction_prompt"]);
  if (/\b(inventory|backpack|items)\b/.test(lower)) selected.add("inventory");
  if (/\b(shop|store|purchase)\b/.test(lower)) selected.add("shop");
  if (/\b(settings|options|accessibility)\b/.test(lower)) selected.add("settings");
  if (/\b(progression|level|experience|xp)\b/.test(lower)) selected.add("progression");
  if (/\b(quests?|missions?|objectives?)\b/.test(lower)) selected.add("quests");
  if (/\b(leaderboard|ranking|scoreboard)\b/.test(lower)) selected.add("leaderboard");
  if (/\b(loading|streaming)\b/.test(lower)) selected.add("loading_screen");
  if (/\b(character|avatar|profile)\b/.test(lower)) selected.add("character_panel");
  if (/\b(mobile|touch|phone|tablet)\b/.test(lower)) selected.add("mobile_controls");
  return [...selected].map((id) => {
    const component = UI_COMPONENTS[id];
    return {
      ...component,
      responsiveRules: [
        "Use UDim2 scale for major placement and sizing; use offset only for small padding, borders, and touch-target minimums.",
        "Use UIScale with a viewport-size listener that is disconnected when the ScreenGui is destroyed.",
        "Use UIAspectRatioConstraint and UITextSizeConstraint where content shape or readability needs a bound.",
        "Use safe-area-aware anchors, a scrolling fallback, and a compact one-column layout on narrow screens.",
        "Keep a minimum 44 px equivalent touch target, keyboard/gamepad focus, and clear hover/pressed/disabled states.",
      ],
    };
  });
}

function specialistTasks(
  systems: readonly VisualProductionSystem[],
  prompt: string,
): VisualProductionPlan["specialistWorkflow"]["tasks"] {
  const lower = prompt.toLowerCase();
  const tasks: VisualProductionPlan["specialistWorkflow"]["tasks"] = [];
  if (/\b(environment|city|street|forest|village|park|world|map)\b/.test(lower)) {
    tasks.push({
      agentId: "world-ai",
      objective: "Define the environmental art direction, zone boundaries, and sound/light transitions.",
      acceptanceChecks: ["Preserve navigable landmarks.", "Use the shared style tokens and explicit performance budgets."],
    });
  }
  if (/\b(characters?|avatars?|npcs?|citizens?|players?)\b/.test(lower) && systems.includes("animation")) {
    tasks.push({
      agentId: "character-ai",
      objective: "Specify rig type, Animator ownership, character role, and compatibility checks before animation.",
      acceptanceChecks: ["Use a verified rig and actual Animator.", "Do not invent animation asset IDs."],
    });
  }
  if (systems.includes("animation")) {
    tasks.push({
      agentId: "animation-ai",
      objective: "Plan the smallest required animation state set with rig checks, priorities, transitions, and gameplay timing.",
      acceptanceChecks: ["Use verified R15/R6/custom-rig-compatible assets.", "Use TweenService only for non-character motion."],
    });
  }
  if (systems.includes("vfx")) {
    tasks.push({
      agentId: "vfx-ai",
      objective: "Choose bounded reusable effect profiles and deterministic cleanup behavior.",
      acceptanceChecks: ["Respect the emitter budget.", "No guessed texture IDs or permanent per-effect loops."],
    });
  }
  if (systems.includes("audio")) {
    tasks.push({
      agentId: "audio-ai",
      objective: "Map scene zones and interactions to licensed, verified sound assets and spatial audio settings.",
      acceptanceChecks: ["Every asset is verified before use.", "Set loop, volume, rolloff, SoundGroup, and cleanup policy."],
    });
  }
  if (systems.includes("ui")) {
    tasks.push({
      agentId: "ui-ai",
      objective: "Design a coherent, responsive component hierarchy using the shared palette and typography tokens.",
      acceptanceChecks: ["Scale-first desktop/tablet/mobile layouts.", "Include safe areas, constraints, focus, touch, and state feedback."],
    });
  }
  return tasks;
}

export function createVisualProductionPlan(
  prompt: string,
  systems: readonly VisualProductionSystem[] = VISUAL_PRODUCTION_SYSTEMS,
  platforms: readonly VisualProductionPlatform[] = VISUAL_PRODUCTION_PLATFORMS,
  studioTools: readonly Tool[] = [],
): VisualProductionPlan {
  const style = chooseStyle(prompt);
  const toolNames = new Set(studioTools.map((tool) => tool.name));
  const blenderTools = [...toolNames].filter((name) => name.startsWith("bloxbot_blender__"));
  const availableTools = AVAILABLE_TOOL_NAMES.filter((name) => toolNames.has(name));
  const enabled = new Set(systems);
  const blenderAnimationTools = blenderTools.filter((name) => /animation|rig|action|keyframe/i.test(name));
  const blenderExportTools = blenderTools.filter((name) => /export/i.test(name));

  return {
    version: 1,
    prompt,
    platforms: [...platforms],
    style,
    capabilities: {
      availableTools,
      assetSearch: toolNames.has("search_asset"),
      assetInsertion: toolNames.has("insert_asset"),
      luauExecution: toolNames.has("execute_luau"),
      playtest: toolNames.has("start_stop_play"),
      consoleInspection: toolNames.has("get_console_output"),
      blenderTools,
      blenderAnimationTools,
      blenderExportTools,
    },
    animation: enabled.has("animation") ? makeAnimationPlan(prompt, style, toolNames) : null,
    vfx: enabled.has("vfx") ? makeVfxPlan(prompt) : null,
    audio: enabled.has("audio") ? makeAudioPlan(prompt) : null,
    ui: enabled.has("ui")
      ? {
          components: selectedUiComponents(prompt),
          tokens: {
            palette: style.palette,
            typography: style.typography,
            spacingScale: style.spacingScale,
            cornerRadius: style.cornerRadius,
          },
          guidance: [
            "Build reusable ScreenGui components from shared tokens; do not style each screen independently.",
            "Prefer Frame, TextLabel, TextButton, ImageLabel/ImageButton, UIListLayout/UIGridLayout, UIPadding, UICorner, UIStroke, UIGradient, UIScale, UIAspectRatioConstraint, and UITextSizeConstraint where appropriate.",
            "Use TweenService for short state transitions; disconnect viewport listeners and destroy transient panels when their owner closes.",
            "Use responsive scale-based layouts, safe-area anchors, scrolling fallback, and accessible text/focus/touch states.",
            "Do not claim a mobile layout is validated without a narrow viewport Studio test or screen capture.",
          ],
        }
      : null,
    specialistWorkflow: {
      mode: "bounded-subagents-if-available",
      maxConcurrent: 1,
      tasks: specialistTasks(systems, prompt),
    },
    verification: [
      "Inspect the selected Studio target before editing and confirm the exact destination hierarchy.",
      "Use only tools and arguments present in the current MCP tools/list response; do not infer missing capabilities.",
      "If execute_luau is advertised, review and statically validate the generated Luau before a small, user-approved Studio change.",
      "When available, test in Play mode, inspect get_console_output, and capture the resulting UI/effects with screen_capture.",
      "Treat a successful tool response as necessary but not sufficient: inspect the resulting instances, rig, asset loading, responsive layout, and cleanup.",
    ],
    safety: [
      "Planning only: this tool does not search assets, execute Luau, edit Studio/Blender, upload, publish, or claim runtime success.",
      "Never invent AnimationId, SoundId, texture IDs, or asset provenance; set asset IDs only from actual tool results or explicit user input.",
      "Ask for approval before inserting third-party assets, changing existing scenes, publishing, or making persistent changes.",
      "Do not run arbitrary generated Python in Blender or assume the community Blender add-on is sandboxed.",
      "If a required tool, schema, asset, rig, license, or user-approval path is unavailable, state the blocker and stop that operation.",
    ],
  };
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export function planVisualProduction(
  args: Record<string, unknown>,
  studioTools: readonly Tool[],
): CallToolResult {
  const prompt = args.prompt;
  const systems = args.systems ?? VISUAL_PRODUCTION_SYSTEMS;
  const platforms = args.platforms ?? VISUAL_PRODUCTION_PLATFORMS;
  if (typeof prompt !== "string" || prompt.trim().length === 0 || prompt.length > 4000) {
    return errorResult("prompt must be a non-empty string of at most 4000 characters.");
  }
  if (
    Object.keys(args).some((key) => !["prompt", "systems", "platforms"].includes(key)) ||
    !Array.isArray(systems) ||
    systems.length < 1 ||
    systems.length > VISUAL_PRODUCTION_SYSTEMS.length ||
    systems.some((system) => !VISUAL_PRODUCTION_SYSTEMS.includes(system as VisualProductionSystem)) ||
    new Set(systems).size !== systems.length ||
    !Array.isArray(platforms) ||
    platforms.length < 1 ||
    platforms.length > VISUAL_PRODUCTION_PLATFORMS.length ||
    platforms.some((platform) => !VISUAL_PRODUCTION_PLATFORMS.includes(platform as VisualProductionPlatform)) ||
    new Set(platforms).size !== platforms.length
  ) {
    return errorResult("systems and platforms must contain unique supported values; no other arguments are accepted.");
  }

  const plan = createVisualProductionPlan(
    prompt.trim(),
    systems as VisualProductionSystem[],
    platforms as VisualProductionPlatform[],
    studioTools,
  );
  return {
    content: [{ type: "text", text: JSON.stringify({ planningOnly: true, plan }, null, 2) }],
  };
}
