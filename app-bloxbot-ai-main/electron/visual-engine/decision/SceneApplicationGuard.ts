import type { SceneSection, VisualScenePlan } from "../planner/VisualPlanTypes";

/**
 * What must be true before a generated scene may be inserted into Studio.
 * `generate_scene` writes content directly into the place, so it is treated as a
 * modifying operation rather than a read.
 */
export interface SceneApplyPreconditions {
  /** The plan the caller intends to apply. */
  plan: VisualScenePlan;
  /** Section ids to generate; defaults to the whole plan when omitted. */
  sectionIds?: readonly string[];
  /** Studio id the caller verified against list_roblox_studios. */
  studioId: string | null;
  /** Studio ids the MCP server actually reported as connected. */
  connectedStudioIds: readonly string[];
  /** Where the generated content will be placed. */
  destination: string | null;
  /** A summary of what already exists at the destination. */
  existingContent: readonly string[];
  /** Set only by an explicit user go-ahead for this plan. */
  userApproved: boolean;
  /** Whether generate_scene accepts reference images in this MCP build. */
  referenceImagesSupported: boolean;
}

export interface SceneApplyBlockedReason {
  code:
    | "no_sections"
    | "unknown_section"
    | "unverified_studio"
    | "no_destination"
    | "destination_occupied"
    | "no_approval"
    | "unsupported_reference_images";
  message: string;
}

export interface SceneApplyPlan {
  allowed: boolean;
  blockedReasons: SceneApplyBlockedReason[];
  /** The preview the user should see before approving. */
  preview: ScenePreview;
  /** Ordered calls to make once allowed. */
  operations: SceneApplyOperation[];
}

export interface SceneApplyOperation {
  sectionId: string;
  sectionLabel: string;
  tool: "generate_scene";
  containerPath: string;
  arguments: Record<string, unknown>;
  /** What "did not change the place" looks like, for the post-check. */
  preserveExisting: boolean;
}

export interface ScenePreview {
  planTitle: string;
  destination: string | null;
  studioId: string | null;
  existingContent: string[];
  sections: {
    id: string;
    label: string;
    containerPath: string;
    sizeStuds: [number, number, number];
    position: [number, number, number];
    referenceImages: string[];
    prompt: string;
  }[];
  notes: string[];
}

function boundingBoxArguments(section: SceneSection): Record<string, unknown> {
  return {
    min: section.bounds.min,
    max: section.bounds.max,
    size: section.bounds.size,
  };
}

/**
 * Turns a scene plan into an ordered, reviewed set of `generate_scene` calls.
 *
 * It refuses rather than guesses: an unverified Studio, an occupied destination or
 * a missing approval all block the plan, and the caller gets the reasons plus the
 * preview to show the user.
 */
export function prepareSceneApplication(preconditions: SceneApplyPreconditions): SceneApplyPlan {
  const { plan, studioId, connectedStudioIds, destination, existingContent, userApproved } =
    preconditions;
  const blockedReasons: SceneApplyBlockedReason[] = [];
  const notes: string[] = [];

  const requestedSections = preconditions.sectionIds
    ? plan.sections.filter((section) => preconditions.sectionIds?.includes(section.id))
    : plan.sections;

  if (plan.sections.length === 0) {
    blockedReasons.push({
      code: "no_sections",
      message: "This plan has no sections to generate.",
    });
  }

  const missingSections = (preconditions.sectionIds ?? []).filter(
    (id) => !plan.sections.some((section) => section.id === id),
  );
  if (missingSections.length > 0) {
    blockedReasons.push({
      code: "unknown_section",
      message: `These sections are not part of this plan: ${missingSections.join(", ")}.`,
    });
  }

  if (!studioId || !connectedStudioIds.includes(studioId)) {
    blockedReasons.push({
      code: "unverified_studio",
      message:
        "Choose a Studio instance from list_roblox_studios first; generated content is inserted into a specific place.",
    });
  }

  if (!destination || destination.trim() === "") {
    blockedReasons.push({
      code: "no_destination",
      message: "Name the destination instance for the generated sections, for example Workspace.CityDistrict.",
    });
  } else if (existingContent.length > 0) {
    // Never overwrite what the user already built. A new folder is required.
    blockedReasons.push({
      code: "destination_occupied",
      message: `'${destination}' already contains ${existingContent.slice(0, 5).join(", ")}. Generated content must go into a new, empty container so the existing environment is preserved.`,
    });
  }

  if (!userApproved) {
    blockedReasons.push({
      code: "no_approval",
      message:
        "Generating a scene modifies the place directly. Show the preview to the user and get their approval before applying it.",
    });
  }

  const sectionsWithImages = requestedSections.filter(
    (section) => (section.referenceImages?.length ?? 0) > 0,
  );
  if (sectionsWithImages.length > 0 && !preconditions.referenceImagesSupported) {
    blockedReasons.push({
      code: "unsupported_reference_images",
      message:
        "This Studio MCP build's generate_scene does not accept reference images, so the prepared images cannot be attached.",
    });
  }

  const allowed = blockedReasons.length === 0;

  if (requestedSections.length > 3) {
    notes.push(
      `This plan generates ${requestedSections.length} sections. Generate them one at a time and inspect each result before starting the next.`,
    );
  }
  if (!preconditions.referenceImagesSupported && sectionsWithImages.length === 0) {
    notes.push(
      "generate_scene is used with a text prompt only; this build exposes no reference-image input.",
    );
  }

  const operations: SceneApplyOperation[] = requestedSections.map((section) => ({
    sectionId: section.id,
    sectionLabel: section.label,
    tool: "generate_scene",
    containerPath: section.containerPath,
    arguments: {
      studio_id: studioId ?? "",
      prompt: section.prompt,
      destination: section.containerPath,
      bounding_box: boundingBoxArguments(section),
      ...(preconditions.referenceImagesSupported && section.referenceImages?.length
        ? { reference_images: section.referenceImages }
        : {}),
    },
    preserveExisting: true,
  }));

  return {
    allowed,
    blockedReasons,
    preview: {
      planTitle: plan.title,
      destination,
      studioId,
      existingContent: [...existingContent],
      sections: requestedSections.map((section) => ({
        id: section.id,
        label: section.label,
        containerPath: section.containerPath,
        sizeStuds: section.bounds.size,
        position: section.position,
        referenceImages: section.referenceImages ?? [],
        prompt: section.prompt,
      })),
      notes,
    },
    operations,
  };
}

/**
 * Verifies after generation that the pre-existing content survived. Returning
 * names rather than a boolean keeps the caller's report honest.
 */
export function verifyExistingContentPreserved(
  before: readonly string[],
  after: readonly string[],
): { preserved: boolean; missing: string[]; added: string[] } {
  const afterSet = new Set(after);
  const beforeSet = new Set(before);
  const missing = before.filter((name) => !afterSet.has(name));
  const added = after.filter((name) => !beforeSet.has(name));
  return { preserved: missing.length === 0, missing, added };
}
