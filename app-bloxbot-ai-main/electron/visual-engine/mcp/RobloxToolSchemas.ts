import type {
  VisualToolCategory,
  VisualToolSchemaState,
  VisualToolStatus,
} from "../../../src/types/visualEngine";

type Tool = { readonly inputSchema?: unknown };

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

export interface CompiledToolInputSchema {
  schemaKey: string;
  validate(input: unknown): { valid: boolean; errorMessage?: string; errors?: string[] };
}

const MAX_COMPILED_SCHEMAS = 128;
const compiledSchemas = new Map<string, CompiledToolInputSchema>();

export function compileToolInputSchema(inputSchema: unknown): CompiledToolInputSchema {
  const schemaErrors = validateSchemaDefinition(inputSchema);
  if (schemaErrors.length > 0) throw new Error(schemaErrors.join(" "));

  const schemaKey = JSON.stringify(inputSchema);
  if (schemaKey === undefined) throw new Error("Tool input schema is not serializable JSON.");
  const cached = compiledSchemas.get(schemaKey);
  if (cached) return cached;

  const compiled: CompiledToolInputSchema = {
    schemaKey,
    validate: (input) => {
      const errors = validateJsonSchemaValue(inputSchema, inputSchema, input);
      return errors.length === 0
        ? { valid: true }
        : {
            valid: false,
            errorMessage: errors.slice(0, 10).join(" "),
            errors: errors.slice(0, 10),
          };
    },
  };
  if (compiledSchemas.size >= MAX_COMPILED_SCHEMAS) {
    const oldestKey = compiledSchemas.keys().next().value;
    if (typeof oldestKey === "string") compiledSchemas.delete(oldestKey);
  }
  compiledSchemas.set(schemaKey, compiled);
  return compiled;
}

const JSON_SCHEMA_TYPES = new Set([
  "array",
  "boolean",
  "integer",
  "null",
  "number",
  "object",
  "string",
]);
const MAX_SCHEMA_DEPTH = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function schemaMap(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function validateSchemaDefinition(input: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(input) || input.type !== "object") {
    return ["Tool input schema must declare an object at its root."];
  }

  const visit = (schema: unknown, path: string, depth: number): void => {
    if (depth > MAX_SCHEMA_DEPTH) {
      errors.push(`${path} exceeds the supported schema nesting depth.`);
      return;
    }
    if (typeof schema === "boolean") return;
    if (!isRecord(schema)) {
      errors.push(`${path} must be a JSON Schema object.`);
      return;
    }

    const type = schema.type;
    const types = typeof type === "string" ? [type] : Array.isArray(type) ? type : [];
    if (
      type !== undefined &&
      (types.length === 0 || types.some((entry) => typeof entry !== "string" || !JSON_SCHEMA_TYPES.has(entry)))
    ) {
      errors.push(`${path}.type contains an unsupported JSON Schema type.`);
    }
    if (
      schema.required !== undefined &&
      (!Array.isArray(schema.required) ||
        schema.required.some((name) => typeof name !== "string") ||
        new Set(schema.required).size !== schema.required.length)
    ) {
      errors.push(`${path}.required must be an array of unique property names.`);
    }
    for (const key of ["properties", "patternProperties", "$defs", "definitions"]) {
      const entries = schemaMap(schema[key]);
      if (schema[key] !== undefined && !entries) {
        errors.push(`${path}.${key} must be an object.`);
        continue;
      }
      if (entries) {
        for (const [name, child] of Object.entries(entries)) {
          if (key === "patternProperties") {
            try {
              new RegExp(name);
            } catch {
              errors.push(`${path}.${key} contains an invalid regular expression.`);
            }
          }
          visit(child, `${path}.${key}.${name}`, depth + 1);
        }
      }
    }
    for (const key of ["additionalProperties", "unevaluatedProperties", "contains", "not", "if", "then", "else", "propertyNames", "additionalItems", "unevaluatedItems"]) {
      if (schema[key] !== undefined) visit(schema[key], `${path}.${key}`, depth + 1);
    }
    if (schema.items !== undefined) {
      if (Array.isArray(schema.items)) {
        schema.items.forEach((child, index) => visit(child, `${path}.items[${index}]`, depth + 1));
      } else {
        visit(schema.items, `${path}.items`, depth + 1);
      }
    }
    for (const key of ["allOf", "anyOf", "oneOf", "prefixItems"]) {
      if (schema[key] === undefined) continue;
      if (!Array.isArray(schema[key])) {
        errors.push(`${path}.${key} must be an array of schemas.`);
        continue;
      }
      schema[key].forEach((child, index) => visit(child, `${path}.${key}[${index}]`, depth + 1));
    }
    if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
      errors.push(`${path}.enum must be a non-empty array.`);
    }
    if (schema.pattern !== undefined && typeof schema.pattern === "string") {
      try {
        new RegExp(schema.pattern);
      } catch {
        errors.push(`${path}.pattern is not a valid regular expression.`);
      }
    } else if (schema.pattern !== undefined) {
      errors.push(`${path}.pattern must be a string.`);
    }
  };

  visit(input, "$", 0);
  return errors;
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => jsonEqual(item, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every((key) => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]))
    );
  }
  return false;
}

function resolveSchemaReference(root: unknown, reference: string): unknown {
  if (!reference.startsWith("#/")) return undefined;
  let current = root;
  for (const part of reference.slice(2).split("/")) {
    const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isRecord(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

function matchesSchemaType(type: string, value: unknown): boolean {
  switch (type) {
    case "array":
      return Array.isArray(value);
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "null":
      return value === null;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "object":
      return isRecord(value);
    case "string":
      return typeof value === "string";
    default:
      return false;
  }
}

function validateJsonSchemaValue(
  root: unknown,
  schemaValue: unknown,
  value: unknown,
  path = "arguments",
  depth = 0,
): string[] {
  if (depth > MAX_SCHEMA_DEPTH) return [`${path} exceeds the supported schema nesting depth.`];
  if (schemaValue === true) return [];
  if (schemaValue === false) return [`${path} is not permitted by the advertised schema.`];
  if (!isRecord(schemaValue)) return [`${path} has an invalid schema.`];

  const errors: string[] = [];
  const schema = schemaValue;
  if (typeof schema.$ref === "string") {
    const target = resolveSchemaReference(root, schema.$ref);
    if (target === undefined) errors.push(`${path} refers to an unsupported or missing schema reference.`);
    else errors.push(...validateJsonSchemaValue(root, target, value, path, depth + 1));
  }
  const types = typeof schema.type === "string"
    ? [schema.type]
    : Array.isArray(schema.type)
      ? schema.type.filter((type): type is string => typeof type === "string")
      : [];
  if (types.length > 0 && !types.some((type) => matchesSchemaType(type, value))) {
    return [`${path} must match one of the advertised types: ${types.join(", ")}.`];
  }
  if (Object.hasOwn(schema, "const") && !jsonEqual(value, schema.const)) {
    errors.push(`${path} does not match the advertised constant.`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => jsonEqual(candidate, value))) {
    errors.push(`${path} must be one of the advertised values.`);
  }
  for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
    const variants = schema[keyword];
    if (!Array.isArray(variants)) continue;
    const matchCount = variants.filter(
      (variant) => validateJsonSchemaValue(root, variant, value, path, depth + 1).length === 0,
    ).length;
    if (
      (keyword === "allOf" && matchCount !== variants.length) ||
      (keyword === "anyOf" && matchCount === 0) ||
      (keyword === "oneOf" && matchCount !== 1)
    ) {
      errors.push(`${path} does not satisfy the advertised ${keyword} constraint.`);
    }
  }
  if (
    schema.not !== undefined &&
    validateJsonSchemaValue(root, schema.not, value, path, depth + 1).length === 0
  ) {
    errors.push(`${path} matches a value explicitly excluded by the schema.`);
  }
  if (typeof value === "string") validateStringSchema(schema, value, path, errors);
  if (typeof value === "number" && Number.isFinite(value)) validateNumberSchema(schema, value, path, errors);
  if (Array.isArray(value)) validateArraySchema(root, schema, value, path, depth, errors);
  if (isRecord(value)) validateObjectSchema(root, schema, value, path, depth, errors);
  return errors;
}

function validateStringSchema(
  schema: Record<string, unknown>,
  value: string,
  path: string,
  errors: string[],
): void {
  const length = Array.from(value).length;
  if (typeof schema.minLength === "number" && length < schema.minLength) {
    errors.push(`${path} is shorter than the advertised minimum length.`);
  }
  if (typeof schema.maxLength === "number" && length > schema.maxLength) {
    errors.push(`${path} exceeds the advertised maximum length.`);
  }
  if (typeof schema.pattern === "string") {
    try {
      if (!new RegExp(schema.pattern).test(value)) errors.push(`${path} does not match the advertised pattern.`);
    } catch {
      errors.push(`${path} cannot be checked because the advertised pattern is invalid.`);
    }
  }
}

function validateNumberSchema(
  schema: Record<string, unknown>,
  value: number,
  path: string,
  errors: string[],
): void {
  if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path} is below the advertised minimum.`);
  if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path} exceeds the advertised maximum.`);
  if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) errors.push(`${path} must exceed the advertised exclusive minimum.`);
  if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) errors.push(`${path} must be below the advertised exclusive maximum.`);
  if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
    const quotient = value / schema.multipleOf;
    if (Math.abs(quotient - Math.round(quotient)) > 1e-10) errors.push(`${path} is not a multiple of the advertised value.`);
  }
}

function validateArraySchema(
  root: unknown,
  schema: Record<string, unknown>,
  value: unknown[],
  path: string,
  depth: number,
  errors: string[],
): void {
  if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path} has fewer than the advertised minimum items.`);
  if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(`${path} exceeds the advertised maximum items.`);
  if (schema.uniqueItems === true && value.some((entry, index) => value.slice(0, index).some((previous) => jsonEqual(previous, entry)))) {
    errors.push(`${path} contains duplicate items.`);
  }
  const prefixItems = Array.isArray(schema.prefixItems) ? schema.prefixItems : Array.isArray(schema.items) ? schema.items : [];
  prefixItems.forEach((itemSchema, index) => {
    if (index < value.length) visitJsonSchema(root, itemSchema, value[index], `${path}[${index}]`, depth + 1, errors);
  });
  if (!Array.isArray(schema.items) && schema.items !== undefined) {
    for (let index = prefixItems.length; index < value.length; index += 1) {
      visitJsonSchema(root, schema.items, value[index], `${path}[${index}]`, depth + 1, errors);
    }
  }
  if (schema.contains !== undefined) {
    const matches = value.filter((entry, index) =>
      visitJsonSchema(root, schema.contains, entry, `${path}[${index}]`, depth + 1, []).length === 0,
    ).length;
    const minContains = typeof schema.minContains === "number" ? schema.minContains : 1;
    const maxContains = typeof schema.maxContains === "number" ? schema.maxContains : Number.POSITIVE_INFINITY;
    if (matches < minContains || matches > maxContains) errors.push(`${path} does not contain the advertised number of matching items.`);
  }
}

function validateObjectSchema(
  root: unknown,
  schema: Record<string, unknown>,
  value: Record<string, unknown>,
  path: string,
  depth: number,
  errors: string[],
): void {
  const keys = Object.keys(value);
  if (typeof schema.minProperties === "number" && keys.length < schema.minProperties) errors.push(`${path} has fewer than the advertised minimum properties.`);
  if (typeof schema.maxProperties === "number" && keys.length > schema.maxProperties) errors.push(`${path} exceeds the advertised maximum properties.`);
  if (Array.isArray(schema.required)) {
    for (const name of schema.required) {
      if (typeof name === "string" && !Object.hasOwn(value, name)) errors.push(`${path}.${name} is required.`);
    }
  }
  const properties = schemaMap(schema.properties) ?? {};
  const patterns = schemaMap(schema.patternProperties) ?? {};
  for (const key of keys) {
    let matched = false;
    if (Object.hasOwn(properties, key)) {
      matched = true;
      visitJsonSchema(root, properties[key], value[key], `${path}.${key}`, depth + 1, errors);
    }
    for (const [pattern, patternSchema] of Object.entries(patterns)) {
      try {
        if (new RegExp(pattern).test(key)) {
          matched = true;
          visitJsonSchema(root, patternSchema, value[key], `${path}.${key}`, depth + 1, errors);
        }
      } catch {
        errors.push(`${path} cannot be checked because an advertised property pattern is invalid.`);
      }
    }
    if (!matched && schema.additionalProperties === false) errors.push(`${path}.${key} is not an advertised property.`);
    else if (!matched && schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") {
      visitJsonSchema(root, schema.additionalProperties, value[key], `${path}.${key}`, depth + 1, errors);
    }
  }
  if (schema.propertyNames !== undefined) {
    for (const key of keys) visitJsonSchema(root, schema.propertyNames, key, `${path} property name`, depth + 1, errors);
  }
  const dependentRequired = schema.dependentRequired;
  if (isRecord(dependentRequired)) {
    for (const [name, dependencies] of Object.entries(dependentRequired)) {
      if (Object.hasOwn(value, name) && Array.isArray(dependencies)) {
        for (const dependency of dependencies) {
          if (typeof dependency === "string" && !Object.hasOwn(value, dependency)) {
            errors.push(`${path}.${dependency} is required when '${name}' is supplied.`);
          }
        }
      }
    }
  }
}

function visitJsonSchema(
  root: unknown,
  schema: unknown,
  value: unknown,
  path: string,
  depth: number,
  errors: string[],
): string[] {
  const nested = validateJsonSchemaValue(root, schema, value, path, depth);
  errors.push(...nested);
  return nested;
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
  save_place: {
    category: "studio",
    description:
      "Save the open place as a new Roblox place version or back to its local file without publishing.",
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
  generate_animation: {
    category: "character",
    description:
      "Generate an R15 animation from a text prompt or convert an R6 animation asset to R15.",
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
  submit_feedback: {
    category: "other",
    description:
      "Send feedback to Roblox about Studio MCP tool failures, missing capabilities, or workflow friction.",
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
  if (schema.type !== "object") {
    return {
      state: "malformed",
      requiredArgs: [],
      optionalArgs: [],
      properties: {},
      errors: ["Tool input schema must declare an object at its root."],
    };
  }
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
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) ||
      schema.required.some((name) => typeof name !== "string"))
  ) {
    return {
      state: "malformed",
      requiredArgs: [],
      optionalArgs: [],
      properties: {},
      errors: ["Tool input schema 'required' must be an array of argument names."],
    };
  }
  try {
    compileToolInputSchema(inputSchema);
  } catch (cause) {
    return {
      state: "malformed",
      requiredArgs: [],
      optionalArgs: [],
      properties: {},
      errors: [
        `Tool input schema is not valid JSON Schema. ${cause instanceof Error ? cause.message : String(cause)}`,
      ],
    };
  }
  const propertyRecord =
    properties && typeof properties === "object"
      ? (properties as Record<string, unknown>)
      : {};
  const propertyNames = Object.keys(propertyRecord);
  const required = Array.isArray(schema.required)
    ? [...new Set(schema.required)]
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
  const validation = compileToolInputSchema(inputSchema).validate(args);
  const errors = validation.valid
    ? []
    : validation.errors ?? [
        validation.errorMessage ?? "Arguments do not match the advertised schema.",
      ];
  for (const required of parsed.requiredArgs) {
    if (typeof args[required] === "string" && !args[required].trim()) {
      errors.push(`Missing required parameter: '${required}'.`);
    }
  }
  return errors;
}
