import type {
  BoundingBox3D,
  SceneSection,
  SceneSectionSummary,
  SectionPurpose,
  VisualScenePlan,
} from "./VisualPlanTypes";

/**
 * Upper bounds for a single `generate_scene` operation. Studio's scene generation
 * degrades badly on very large volumes, so a plan is always split into sections
 * that stay inside these budgets rather than issuing one uncontrolled operation.
 */
export const MAX_SECTION_FOOTPRINT_STUDS = 320;
export const MAX_SECTION_HEIGHT_STUDS = 90;

/** Realism levels that change how much a plan is allowed to invent at once. */
const DENSE_PLAN_REALISM = new Set(["photorealistic", "semi_realistic"]);

export interface SectionPlanningInput {
  planId: string;
  description: string;
  dimensions: BoundingBox3D;
  /** Scope selected by the visual planner, which decides how sections are cut. */
  scope: "complete_scene" | "interior" | "open_area";
  realismLevel: string;
  /** True when the request stays close enough to a one-off study to need no grid. */
  singleArea: boolean;
  containerRoot: string;
  supportingAssets: readonly string[];
  /** Human-facing prompt for one section, from the prompt intelligence layer. */
  promptFor(section: SceneSectionDraft): string;
}

/** Mutable description of a section before its prompt is rendered. */
export interface SceneSectionDraft {
  label: string;
  purpose: SectionPurpose;
  bounds: BoundingBox3D;
  position: [number, number, number];
  /** Fractional extent of the parent volume this section covers. */
  row: number;
  column: number;
  index: number;
  total: number;
}

function boundsFor(
  centerX: number,
  centerZ: number,
  width: number,
  height: number,
  depth: number,
): BoundingBox3D {
  return {
    min: [centerX - width / 2, 0, centerZ - depth / 2],
    max: [centerX + width / 2, height, centerZ + depth / 2],
    size: [width, height, depth],
  };
}

function gridCount(size: number, limit: number): number {
  return Math.max(1, Math.ceil(size / limit));
}

/**
 * Cuts a scene volume into generation sections.
 *
 * Deterministic on purpose: the same plan always yields the same sections, so a
 * retried or resumed job addresses the same content and duplicate detection works.
 */
export function planSceneSections(input: SectionPlanningInput): {
  sections: SceneSection[];
  sectioning: SceneSectionSummary;
} {
  const [width, height, depth] = input.dimensions.size;
  const originX = input.dimensions.min[0];
  const originZ = input.dimensions.min[2];

  if (input.scope === "interior") {
    // Interiors are cut by room volume, not by a plan grid: a house is produced
    // room by room so each room keeps credible proportions and furniture scale.
    const roomsAcross = Math.min(3, gridCount(width, 90));
    const roomsDeep = Math.min(3, gridCount(depth, 110));
    const columns = Math.max(roomsAcross, 1);
    const rows = Math.max(roomsDeep, 1);
    const sectionWidth = width / columns;
    const sectionDepth = depth / rows;
    const drafts: SceneSectionDraft[] = [];

    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const index = drafts.length;
        const centerX = originX + sectionWidth * (column + 0.5);
        const centerZ = originZ + sectionDepth * (row + 0.5);
        drafts.push({
          label: `Room ${index + 1}`,
          purpose: "interior_room",
          bounds: boundsFor(centerX, centerZ, sectionWidth, height, sectionDepth),
          position: [centerX, height / 2, centerZ],
          row,
          column,
          index,
          total: rows * columns,
        });
      }
    }

    return {
      sections: drafts.map((draft) => toSection(input, draft)),
      sectioning: {
        rule: "interior_room",
        purpose: `Split into ${drafts.length} room-scale volumes so each room keeps believable proportions, door scale and furniture spacing.`,
      },
    };
  }

  if (input.singleArea) {
    const draft: SceneSectionDraft = {
      label: "Primary area",
      purpose: input.scope === "open_area" ? "open_area" : "lot",
      bounds: input.dimensions,
      position: [
        input.dimensions.min[0] + width / 2,
        height / 2,
        input.dimensions.min[2] + depth / 2,
      ],
      row: 0,
      column: 0,
      index: 0,
      total: 1,
    };
    return {
      sections: [toSection(input, draft)],
      sectioning: {
        rule: "single_area",
        purpose:
          "The requested area fits a single bounded generation operation, so it is generated once inside a fixed bounding box.",
      },
    };
  }

  // Exteriors are cut on a plan grid. Dense realism gets smaller sections because
  // more detail per square stud means a larger volume would exceed the budget.
  const limit = DENSE_PLAN_REALISM.has(input.realismLevel)
    ? Math.floor(MAX_SECTION_FOOTPRINT_STUDS / 2)
    : MAX_SECTION_FOOTPRINT_STUDS;
  const columns = gridCount(width, limit);
  const rows = gridCount(depth, limit);
  const sectionWidth = width / columns;
  const sectionDepth = depth / rows;
  const sectionHeight = Math.min(height, MAX_SECTION_HEIGHT_STUDS);
  const drafts: SceneSectionDraft[] = [];

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = drafts.length;
      const centerX = originX + sectionWidth * (column + 0.5);
      const centerZ = originZ + sectionDepth * (row + 0.5);
      drafts.push({
        label: sectionLabel(row, column, rows, columns),
        purpose: "block",
        bounds: boundsFor(centerX, centerZ, sectionWidth, sectionHeight, sectionDepth),
        position: [centerX, sectionHeight / 2, centerZ],
        row,
        column,
        index,
        total: rows * columns,
      });
    }
  }

  return {
    sections: drafts.map((draft) => toSection(input, draft)),
    sectioning: {
      rule: "section_grid",
      purpose: `Split into a ${columns}x${rows} grid of bounded volumes (no larger than ${limit} studs across) so each section generates predictably instead of attempting the whole environment in one operation.`,
    },
  };
}

function sectionLabel(row: number, column: number, rows: number, columns: number): string {
  const vertical = ["north", "central", "south", "outer north", "outer south"][row] ?? `row ${row + 1}`;
  const horizontal =
    ["west", "middle", "east", "outer west", "outer east"][column] ?? `column ${column + 1}`;
  if (rows === 1) return `${capitalize(horizontal)} strip`;
  if (columns === 1) return `${capitalize(vertical)} strip`;
  return `${capitalize(vertical)} ${horizontal} block`;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function toSection(input: SectionPlanningInput, draft: SceneSectionDraft): SceneSection {
  const requirementIds = [
    "studio_target_verified",
    "existing_children_preserved",
    "bounding_box_respected",
    "user_approval",
  ] as const;

  return {
    id: `${input.planId}_sec${String(draft.index + 1).padStart(2, "0")}`,
    label: draft.label,
    order: draft.index,
    purpose: draft.purpose,
    bounds: draft.bounds,
    position: draft.position,
    containerPath: `${input.containerRoot}.${sanitizeName(draft.label)}`,
    prompt: input.promptFor(draft),
    supportingAssets: [...input.supportingAssets],
    requireUserApproval: true,
    validationRequirements: [...requirementIds],
  };
}

/**
 * Studio instance names are also Luau identifiers in paths and must not contain
 * separators or control characters.
 */
export function sanitizeName(value: string): string {
  return value
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .slice(0, 60);
}

/** Describes a plan's sections as they would appear in Studio. */
export function describeSections(plan: Pick<VisualScenePlan, "sections">): string {
  return plan.sections
    .map(
      (section) =>
        `${section.order + 1}. ${section.label} -> ${section.containerPath} (${section.bounds.size.map((value) => Math.round(value)).join(" x ")} studs)`,
    )
    .join("\n");
}
