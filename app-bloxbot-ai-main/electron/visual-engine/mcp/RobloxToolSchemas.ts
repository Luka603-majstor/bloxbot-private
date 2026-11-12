import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type {
  VisualToolCategory,
  VisualToolSchemaState,
  VisualToolStatus,
} from "../../../src/types/visualEngine";

export interface ToolContextRequirements {
  readonly requiresStudioId: boolean;
  readonly supportedDatamodels?: readonly ("Edit" | "Server" | "Client")[];
  readonly requiresScriptPath?: boolean;
}

export interface KnownToolDefinition {
  readonly category: VisualToolCategory;
  readonly description: string;
  readonly contextRequirements?: ToolContextRequirements;
}

/**
 * Known tools exposed by Roblox Studio's built-in MCP server.
 * Used for categorizing, fallbacks, and parameter requirements.
 */
export const KNOWN_STUDIO_TOOLS: Readonly<Record<string, KnownToolDefinition>> = {
  // Core development
  script_read: {
    category: "core",
    description: "Read a script's source from the place.",
    contextRequirements: { requiresStudioId: true, requiresScriptPath: true },
  },
  multi_edit: {
    category: "core",
    description: "Apply edits to a script in Studio.",
    contextRequirements: { requiresStudioId: true, requiresScriptPath: true },
  },
  script_search: {
    category: "core",
    description: "Search scripts in the place.",
    contextRequirements: { requiresStudioId: true },
  },
  script_grep: {
    category: "core",
    description: "Search script contents for a pattern.",
    contextRequirements: { requiresStudioId: true },
  },
  execute_luau: {
    category: "core",
    description: "Run Luau in a Studio datamodel.",
    // Datamodel support is validated against the live schema when advertised.
    contextRequirements: { requiresStudioId: true },
  },
  search_game_tree: {
    category: "core",
    description: "Search the instance tree by name or path.",
    contextRequirements: { requiresStudioId: true },
  },
  inspect_instance: {
    category: "core",
    description: "Inspect an instance's properties.",
    contextRequirements: { requiresStudioId: true },
  },
  subagent: {
    category: "core",
    description: "Delegate work to a Studio subagent.",
    contextRequirements: { requiresStudioId: true },
  },

  // Studio and playtesting
  
  list_roblox_studios: {
    category: "studio",
    description: "List connected Roblox Studio instances.",
    contextRequirements: { requiresStudioId: false },
  },
  get_studio_state: {
    category: "studio",
    description: "Read the current Studio state.",
    contextRequirements: { requiresStudioId: true },
  },
  start_stop_play: {
    category: "studio",
    description: "Start or stop a playtest session.",
    contextRequirements: { requiresStudioId: true },
  },
  get_console_output: {
    category: "studio",
    description: "Read the Studio output console.",
    contextRequirements: { requiresStudioId: true },
  },
  screen_capture: {
    category: "studio",
    description: "Capture the Studio viewport.",
    contextRequirements: { requiresStudioId: true },
  },
  character_navigation: {
    category: "studio",
    description: "Move the playtest character.",
    contextRequirements: { requiresStudioId: true },
  },
  user_keyboard_input: {
    category: "studio",
    description: "Send keyboard input during playtests.",
    contextRequirements: { requiresStudioId: true },
  },
  user_mouse_input: {
    category: "studio",
    description: "Send mouse input during playtests.",
    contextRequirements: { requiresStudioId: true },
  },

  // Asset discovery
  search_asset: {
    category: "assets",
    description: "Search the Roblox asset catalog.",
    contextRequirements: { requiresStudioId: false },
  },
  insert_asset: {
    category: "assets",
    description: "Insert an asset into the place.",
    contextRequirements: { requiresStudioId: true },
  },
  store_image: {
    category: "assets",
    description: "Store an image for later use.",
    contextRequirements: { requiresStudioId: false },
  },
  upload_image: {
    category: "assets",
    description: "Upload an image to Roblox.",
    contextRequirements: { requiresStudioId: false },
  },

  // 3D generation
  generate_mesh: {
    category: "generation3d",
    description: "Generate a 3D mesh from a prompt.",
    contextRequirements: { requiresStudioId: true },
  },
  generate_material: {
    category: "generation3d",
    description: "Generate a material from a prompt.",
    contextRequirements: { requiresStudioId: true },
  },
  generate_procedural_model: {
    category: "generation3d",
    description: "Generate a procedural model.",
    contextRequirements: { requiresStudioId: true },
  },
  generate_texture: {
    category: "generation3d",
    description: "Generate a texture from a prompt.",
    contextRequirements: { requiresStudioId: true },
  },
  segment_mesh: {
    category: "generation3d",
    description: "Segment an existing mesh.",
    contextRequirements: { requiresStudioId: true },
  },
  generate_scene: {
    category: "generation3d",
    description: "Generate a scene layout.",
    contextRequirements: { requiresStudioId: true },
  },
  wait_job_finished: {
    category: "generation3d",
    description: "Wait for an asynchronous generation job.",
    contextRequirements: { requiresStudioId: true },
  },

  // Character generation
  generate_avatar: {
    category: "character",
    description: "Generate an avatar.",
    contextRequirements: { requiresStudioId: true },
  },
  auto_setup_avatar: {
    category: "character",
    description: "Set up avatar rigging automatically.",
    contextRequirements: { requiresStudioId: true },
  },

  // Documentation and skills
  http_get: {
    category: "documentation",
    description: "Fetch documentation over HTTP.",
    contextRequirements: { requiresStudioId: false },
  },
  skill: {
    category: "documentation",
    description: "Invoke a Studio skill.",
    contextRequirements: { requiresStudioId: false },
  },
  list_skills: {
    category: "documentation",
    description: "List available Studio skills.",
    contextRequirements: { requiresStudioId: false },
  },
  create_skill: {
    category: "documentation",
    description: "Create a Studio skill.",
    contextRequirements: { requiresStudioId: false },
  },
  edit_skill: {
    category: "documentation",
    description: "Edit a Studio skill.",
    contextRequirements: { requiresStudioId: false },
  },

  // Optional Open Cloud
  open_cloud_invoke: {
    category: "open_cloud",
    description: "Invoke an Open Cloud API through Studio.",
    contextRequirements: { requiresStudioId: false },
  },
};

export interface ParsedSchemaInfo {
  state: VisualToolSchemaState;
  requiredArgs: string[];
  optionalArgs: string[];
  properties: Record<string, unknown>;
  errors: string[];
}

/**
 * Parses an MCP tool input schema safely according to the MCP protocol.
 */
export function parseToolInputSchema(inputSchema: unknown): ParsedSchemaInfo {
  if (inputSchema === undefined || inputSchema === null) {
    return { state: "missing", requiredArgs: [], optionalArgs: [], properties: {}, errors: [] };
  }
  if (typeof inputSchema !== "object" || Array.isArray(inputSchema)) {
    return {
      state: "malformed",
      requiredArgs: [],
      optionalArgs: [],
      properties: {},
      errors: ["Tool input schema must be a JSON Schema object."],
    };
  }
  const schema = inputSchema as Record<string, unknown>;
  const properties = schema.properties;
  if (
    properties !== undefined &&
    (typeof properties !== "object" || properties === null || Array.isArray(properties))
  ) {
    return {
      state: "malformed",
      requiredArgs: [],
      optionalArgs: [],
      properties: {},
      errors: ["Tool input schema 'properties' must be a JSON object."],
    };
  }
  if (schema.required !== undefined && !Array.isArray(schema.required)) {
    return {
      state: "malformed",
      requiredArgs: [],
      optionalArgs: [],
      properties: {},
      errors: ["Tool input schema 'required' must be an array of argument names."],
    };
  }
  const propertyRecord =
    properties && typeof properties === "object"
      ? (properties as Record<string, unknown>)
      : {};
  const propertyNames = Object.keys(propertyRecord);
  const required = Array.isArray(schema.required)
    ? [...new Set(schema.required.filter((name): name is string => typeof name === "string"))]
    : [];
  const requiredSet = new Set(required);
  return {
    state: "ok",
    requiredArgs: required,
    optionalArgs: propertyNames.filter((name) => !requiredSet.has(name)),
    properties: propertyRecord,
    errors: [],
  };
}

/**
 * Categorizes a tool name into one of the official Visual Intelligence categories.
 * Works with documented catalog tools as well as experimental or undocumented tools.
 */
export function categorizeToolName(name: string): VisualToolCategory {
  const known = KNOWN_STUDIO_TOOLS[name];
  if (known) return known.category;
  const lower = name.toLowerCase();
  if (lower.includes("avatar")) return "character";
  if (
    lower.includes("generate") ||
    lower.includes("segment") ||
    lower.includes("mesh") ||
    lower.includes("texture") ||
    lower.includes("material") ||
    lower.includes("scene") ||
    lower.includes("job")
  ) {
    return "generation3d";
  }
  if (
    lower.includes("script") ||
    lower.includes("edit") ||
    lower.includes("luau") ||
    lower.includes("instance") ||
    lower.includes("grep") ||
    lower.includes("subagent") ||
    lower.includes("inspect")
  ) {
    return "core";
  }
  if (
    lower.includes("studio") ||
    lower.includes("play") ||
    lower.includes("console") ||
    lower.includes("screen") ||
    lower.includes("capture") ||
    lower.includes("keyboard") ||
    lower.includes("mouse") ||
    lower.includes("navigat") ||
    lower.includes("state")
  ) {
    return "studio";
  }
  if (lower.includes("asset") || lower.includes("image") || lower.includes("insert")) {
    return "assets";
  }
  if (lower.includes("skill") || lower.includes("http") || lower.includes("doc")) {
    return "documentation";
  }
  if (lower.includes("cloud")) return "open_cloud";
  return "other";
}

export interface DiscoveredToolItem {
  name: string;
  description: string;
  inputSchema?: Tool["inputSchema"];
  requiredArgs: string[];
  optionalArgs: string[];
  serverIdentity: string;
  status: VisualToolStatus;
  schemaState: VisualToolSchemaState;
  category: VisualToolCategory;
  lastError: string | null;
  discovered: boolean;
  contextRequirements?: ToolContextRequirements;
  fallback?: string | null;
}

export interface ArgumentValidationResult {
  valid: boolean;
  missingRequired: string[];
  unsupportedDatamodel?: string;
  errors: string[];
}

/**
 * Validates tool call arguments against the discovered schema and context rules.
 * Never invents missing parameters; provides helpful diagnostic error messages.
 */
export function validateToolArguments(
  toolItem: DiscoveredToolItem,
  args: Record<string, unknown>,
): ArgumentValidationResult {
  const missingRequired: string[] = [];
  const errors: string[] = [];

  for (const required of toolItem.requiredArgs) {
    if (args[required] === undefined || args[required] === null) {
      missingRequired.push(required);
      errors.push(`Missing required parameter: '${required}' for tool '${toolItem.name}'`);
    }
  }

  // Validate context requirements if defined
  const context = toolItem.contextRequirements;
  if (context?.requiresStudioId) {
    const studioId = args.studio_id;
    if (typeof studioId !== "string" || !studioId.trim()) {
      if (!missingRequired.includes("studio_id")) {
        missingRequired.push("studio_id");
        errors.push(`Tool '${toolItem.name}' requires a non-empty 'studio_id'`);
      }
    }
  }

  if (context?.supportedDatamodels && args.datamodel_type !== undefined) {
    const datamodel = String(args.datamodel_type);
    if (!context.supportedDatamodels.includes(datamodel as "Edit" | "Server" | "Client")) {
      errors.push(
        `Invalid datamodel_type '${datamodel}' for '${toolItem.name}'. Supported: ${context.supportedDatamodels.join(", ")}`,
      );
      return {
        valid: false,
        missingRequired,
        unsupportedDatamodel: datamodel,
        errors,
      };
    }
  }

  return {
    valid: missingRequired.length === 0 && errors.length === 0,
    missingRequired,
    errors,
  };
}

/** Validates provided arguments using only the live MCP server input schema. */
export function validateInputSchemaArguments(
  inputSchema: unknown,
  args: Record<string, unknown>,
): string[] {
  const parsed = parseToolInputSchema(inputSchema);
  if (parsed.state === "malformed") return parsed.errors;
  if (parsed.state === "missing") return [];
  const errors: string[] = [];
  for (const required of parsed.requiredArgs) {
    if (
      args[required] === undefined ||
      args[required] === null ||
      (typeof args[required] === "string" && !args[required].trim())
    ) {
      errors.push(`Missing required parameter: '${required}'.`);
    }
  }
  for (const [name, value] of Object.entries(args)) {
    if (value === undefined) continue;
    const property = parsed.properties[name];
    if (property === undefined || property === null || typeof property !== "object") continue;
    const schema = property as Record<string, unknown>;
    if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => Object.is(candidate, value))) {
      errors.push(`Parameter '${name}' must be one of the values advertised by Studio.`);
      continue;
    }
    if (typeof schema.type === "string") {
      const validType = schema.type === "integer"
        ? typeof value === "number" && Number.isInteger(value)
        : schema.type === "number"
          ? typeof value === "number" && Number.isFinite(value)
          : schema.type === "object"
            ? value !== null && typeof value === "object" && !Array.isArray(value)
            : schema.type === "array"
              ? Array.isArray(value)
              : schema.type === "null"
                ? value === null
                : typeof value === schema.type;
      if (!validType) errors.push(`Parameter '${name}' must be a ${schema.type} value as advertised by Studio.`);
    }
    if (
      typeof schema.enum === "undefined" &&
      (schema.type === "string" || schema.type === "number" || schema.type === "integer") &&
      typeof schema.minimum === "number" && typeof value === "number" && value < schema.minimum
    ) {
      errors.push(`Parameter '${name}' is below the minimum advertised by Studio.`);
    }
    if (
      (schema.type === "number" || schema.type === "integer") &&
      typeof schema.maximum === "number" && typeof value === "number" && value > schema.maximum
    ) {
      errors.push(`Parameter '${name}' exceeds the maximum advertised by Studio.`);
    }
  }
  return errors;
}
