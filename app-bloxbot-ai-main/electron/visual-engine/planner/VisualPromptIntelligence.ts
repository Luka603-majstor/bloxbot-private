export type PromptTemplateCategory =
  | "architecture"
  | "urban"
  | "nature"
  | "interiors"
  | "industrial"
  | "vehicles"
  | "props"
  | "character_environments";

export interface EnhancedPrompt {
  originalPrompt: string;
  category: PromptTemplateCategory;
  enhancedPrompt: string;
  styleKeywords: string[];
  materialKeywords: string[];
  negativePrompt: string;
  robloxBudgets: {
    maxRecommendedTriangles: number;
    recommendedCollisionFidelity: "Box" | "Hull" | "PreciseConvexDecomposition" | "Default";
  };
}

export interface VisualPromptBriefOptions {
  dimensionsStuds?: readonly [number, number, number];
  dimensionSource?: "user" | "estimated";
  components?: readonly { name: string; purpose: string }[];
}

/**
 * Prompt intelligence templates for generating high-quality Roblox 3D visual assets.
 */
export const VISUAL_PROMPT_TEMPLATES: Record<
  PromptTemplateCategory,
  {
    prefix: string;
    details: string[];
    robloxConstraints: string[];
    negativePrompt: string;
  }
> = {
  architecture: {
    prefix: "Highly detailed 3D architectural model suitable for modern Roblox engine",
    details: [
      "realistic proportions with standard 1 stud = 0.28m scaling",
      "visible foundation slab and grounding trim",
      "multi-layered facade with distinct wall, sill, and lintel materials",
      "recessed window frames with realistic glass panes and weather stripping",
      "architectural roofing with ridge tiles, gutters, and downspout drainage details",
      "subtle surface imperfections, edge bevels, and ambient occlusion",
      "exterior light fixtures, entrance staircase, and architectural molding",
    ],
    robloxConstraints: [
      "clean manifold geometry, no inverted normals",
      "optimized triangle count under 8,000 for building shell",
      "unwrapped UVs with 0.02 island margin for PBR baking",
    ],
    negativePrompt:
      "flat single-color walls, floating building, monolithic untextured part, blurry textures, cartoonish distortions",
  },
  urban: {
    prefix: "Cohesive realistic urban street environment section for Roblox Studio",
    details: [
      "asphalt road with realistic aggregate texture, faint cracks, and painted road markings",
      "granite or concrete curbs with 0.6 stud height transition to sidewalks",
      "modular sidewalk slabs with expansion joints and tactile paving",
      "urban street furniture including cast iron streetlights, storm drains, manhole covers, and waste receptacles",
      "roadside planter boxes or tree pits with protective grates",
    ],
    robloxConstraints: [
      "grid-aligned modular segments for seamless road tiling",
      "flat walking surfaces with simplified collision mesh",
      "budgeted draw calls, instanced prop reuse",
    ],
    negativePrompt:
      "featureless gray slab, road without curbs, missing road markings, floating props, unnatural grid repetition",
  },
  nature: {
    prefix: "Lush natural environment asset with realistic organic silhouettes for Roblox",
    details: [
      "organically tapered trunk and branch hierarchy with realistic bark furrow normal mapping",
      "two-sided foliage clusters with natural canopy density and varied leaf angles",
      "moss-accented base with visible surface root flares anchoring into the ground",
      "subtle color gradation from darker lower canopy to sunlit crown foliage",
    ],
    robloxConstraints: [
      "foliage alpha masking optimized for Roblox Smooth Terrain and Performance",
      "under 3,500 triangles per mature tree model",
      "box or capsule collision for trunk, can-collide false on outer leaf clusters",
    ],
    negativePrompt:
      "lollipop tree, plastic look, floating roots, symmetrical branching, billboard flat cutout",
  },
  interiors: {
    prefix: "Believable furnished interior room layout for Roblox experiences",
    details: [
      "plaster or drywall surfaces with baseboard trim and crown molding",
      "authentic flooring transitions (hardwood planks, polished tiles, or carpet)",
      "correct avatar human scale furniture (seats 1.5 studs high, tables 2.8 studs high)",
      "ambient interior point and spot light fixtures with realistic lumens and shadows",
      "lived-in environmental props (books, mugs, indoor plants, cable management)",
    ],
    robloxConstraints: [
      "accurate room bounds allowing smooth avatar third-person camera navigation",
      "hollow doorways at least 4.5 studs wide and 8 studs high",
      "non-obstructive camera collision boxes",
    ],
    negativePrompt:
      "cramped camera-clipping spaces, furniture with no collision, unshaded walls, blank hollow room",
  },
  industrial: {
    prefix: "Rugged industrial structure with realistic mechanical details for Roblox",
    details: [
      "corrugated steel panels, exposed I-beam steel framing, and concrete pillars",
      "overhead ventilation ducts, industrial conduits, and exterior HVAC units",
      "weathered industrial patina, edge chipping, warning stripes, and caution stencils",
      "catwalks with diamond-plate steel flooring and OSHA-compliant safety railings",
    ],
    robloxConstraints: [
      "modular truss sections matching standard Roblox 4-stud grid increments",
      "precise collision on stairs and catwalk floors",
      "efficient LOD-ready mesh topology",
    ],
    negativePrompt:
      "clean pristine plastic surfaces, missing railings, non-functional stairs, unanchored floating beams",
  },
  vehicles: {
    prefix: "Detailed vehicle model optimized for Roblox driving and display",
    details: [
      "aerodynamic chassis with panel gaps and reflective automotive paint finish",
      "clear glass canopy or tinted windows with interior dash silhouette",
      "rubber tires with realistic tread patterns and detailed wheel rims",
      "headlights, taillights with emissive neon lens materials, and license plates",
    ],
    robloxConstraints: [
      "separated wheel meshes for Roblox constraint/vehicle chassis integration",
      "under 6,000 triangles total vehicle budget",
      "center of mass positioned low for stable vehicle physics",
    ],
    negativePrompt:
      "fused wheels, missing headlights, low poly box car, asymmetric doors, messy mesh topology",
  },
  props: {
    prefix: "High-quality realistic environmental prop model for Roblox games",
    details: [
      "accurate real-world dimensions and weight proportions",
      "PBR material definition with distinct metal, wood, or plastic roughness contrast",
      "edge wear, surface micro-scratches, and subtle dust accumulation",
    ],
    robloxConstraints: [
      "under 1,200 triangles for small to medium props",
      "single draw call PBR material texture set",
      "simple Box or Hull collision mesh",
    ],
    negativePrompt:
      "oversized prop, blurry texture, untextured clay model, floating geometry, excessive polygon density",
  },
  character_environments: {
    prefix: "Atmospheric character setting and staging zone in Roblox Studio",
    details: [
      "framed focal backdrop with dramatic three-point lighting setup",
      "pedestal, flooring, or environmental staging area with rich ground texture",
      "cinematic depth of field and soft atmospheric haze",
    ],
    robloxConstraints: [
      "smooth character navigation boundaries",
      "custom spawn location integration",
    ],
    negativePrompt:
      "flat void background, harsh unshaded lighting, harsh clipping borders",
  },
};

/**
 * Detects the most relevant prompt template category from a user query.
 */
export function detectPromptCategory(query: string): PromptTemplateCategory {
  const lower = query.toLowerCase();

  if (/\b(car|cars|bike|bikes|vehicle|vehicles|truck|trucks|bus)\b/.test(lower)) {
    return "vehicles";
  }
  if (/\b(street|streets|road|roads|sidewalk|sidewalks|city|town|urban|traffic|downtown|alley)\b/.test(lower)) {
    return "urban";
  }
  if (/\b(tree|trees|forest|forests|park|parks|nature|mountain|mountains|rock|rocks|grass|boulder|foliage)\b/.test(lower)) {
    return "nature";
  }
  if (/\b(interior|room|rooms|bedroom|kitchen|living room|office|lobby|furniture)\b/.test(lower)) {
    return "interiors";
  }
  if (/\b(factory|warehouse|industrial|power plant|refinery|hangar)\b/.test(lower)) {
    return "industrial";
  }
  if (/\b(house|building|buildings|mansion|apartment|apartments|cottage|church|castle|villa)\b/.test(lower)) {
    return "architecture";
  }
  if (/\b(lamp|bench|chair|chairs|table|tables|desk|box|barrel|crate|sign|fence|prop|props)\b/.test(lower)) {
    return "props";
  }
  return "architecture";
}

/**
 * Enhances a natural language request into a rich, structured visual creation prompt.
 */
export function enhanceVisualPrompt(
  inputPrompt: string,
  preferredCategory?: PromptTemplateCategory,
  brief: VisualPromptBriefOptions = {},
): EnhancedPrompt {
  const category = preferredCategory ?? detectPromptCategory(inputPrompt);
  const template = VISUAL_PROMPT_TEMPLATES[category];

  const enrichedDetails = [
    `USER REQUEST — preserve this subject and intent without adding unrelated objects: ${inputPrompt.trim()}`,
    `CATEGORY: ${category}`,
    `VISUAL DIRECTION: ${template.prefix}`,
    `CONSTRUCTION DETAILS: ${template.details.join("; ")}`,
    brief.dimensionsStuds
      ? `TARGET SIZE: ${brief.dimensionsStuds.join(" x ")} Roblox studs (${brief.dimensionSource ?? "estimated"}; use as a scale target, not a measured result)`
      : "TARGET SIZE: use user-provided dimensions if available; otherwise make a conservative scale estimate and label it",
    brief.components?.length
      ? `REQUIRED COMPONENTS: ${brief.components.map(({ name, purpose }) => `${name} (${purpose})`).join("; ")}`
      : "",
    `ROBLOX CONSTRAINTS: ${template.robloxConstraints.join("; ")}`,
    "GROUNDING AND INTEGRATION: keep the model grounded, use an intentional pivot and hierarchy, and separate visible geometry from collision where appropriate",
    "UNSPECIFIED DETAILS: make only minimal assumptions needed to complete the requested form; do not invent text, branding, characters, accessories, or gameplay behavior",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    originalPrompt: inputPrompt,
    category,
    enhancedPrompt: `${enrichedDetails}.`,
    styleKeywords: ["realistic", "pbr", "clean-geometry", "architectural", "roblox-studio"],
    materialKeywords: ["diffuse", "normal-map", "roughness", "ao"],
    negativePrompt: template.negativePrompt,
    robloxBudgets: {
      maxRecommendedTriangles: category === "props" ? 1500 : category === "nature" ? 4000 : 8000,
      recommendedCollisionFidelity:
        category === "props" ? "Box" : category === "architecture" ? "PreciseConvexDecomposition" : "Hull",
    },
  };
}
