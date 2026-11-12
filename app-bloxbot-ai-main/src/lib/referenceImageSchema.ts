export interface ReferenceInputShape {
  argument: string;
  multiple: boolean;
  acceptsUrls: boolean;
}

export function readReferenceInputShape(inputSchema: unknown): ReferenceInputShape | null {
  if (inputSchema === null || typeof inputSchema !== "object") return null;
  const properties = (inputSchema as { properties?: unknown }).properties;
  if (properties === null || typeof properties !== "object" || Array.isArray(properties)) {
    return null;
  }

  for (const [name, rawSchema] of Object.entries(properties as Record<string, unknown>)) {
    if (!/image|texture|reference/i.test(name)) continue;
    if (rawSchema === null || typeof rawSchema !== "object" || Array.isArray(rawSchema)) continue;
    const schema = rawSchema as { type?: unknown; format?: unknown };
    return {
      argument: name,
      multiple: schema.type === "array",
      acceptsUrls: /uri|url/i.test(String(schema.format ?? "")),
    };
  }
  return null;
}
