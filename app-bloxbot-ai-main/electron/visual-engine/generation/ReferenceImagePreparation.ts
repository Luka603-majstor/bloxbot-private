import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import {
  readReferenceInputShape,
  type ReferenceInputShape,
} from "../../../src/lib/referenceImageSchema";
import { mcpData, mcpError } from "../../studioQueries";

/** Image container formats a reference image can arrive in. */
export const SUPPORTED_REFERENCE_FORMATS = ["png", "jpg", "jpeg", "webp"] as const;

export const MAX_REFERENCE_IMAGE_BYTES = 12 * 1024 * 1024;

export interface ReferenceImageSource {
  /** Local file path or http(s) URL chosen by the user or found in the workspace. */
  location: string;
  /** Optional caption that tells the model what to take from the image. */
  caption?: string;
}

export interface PreparedReferenceImage {
  source: string;
  storedAssetId: string | null;
  mimeType: string;
  /** True when Studio accepted the image and returned a reference we can pass on. */
  ready: boolean;
  reason: string | null;
}

export interface ReferenceImagePreparationOptions {
  /** Calls Studio's store_image, injected so tests don't need a live MCP. */
  storeImage: (args: Record<string, unknown>) => Promise<CallToolResult>;
  /** Whether the target generation tool documents a reference-image input. */
  referenceInputSupported: boolean;
  /** Tool name the images are being prepared for, used in messages. */
  targetTool: string;
}

export { readReferenceInputShape };
export type { ReferenceInputShape };

function extensionOf(location: string): string | null {
  const match = /\.([a-z0-9]+)(?:\?.*)?$/i.exec(location);
  if (!match) return null;
  const extension = match[1].toLowerCase();
  return (SUPPORTED_REFERENCE_FORMATS as readonly string[]).includes(extension) ? extension : null;
}

/**
 * Prepares local reference images for a generation tool.
 *
 * Images are only stored through Studio's own `store_image`, so nothing is
 * uploaded anywhere by BloxBot itself, and a tool that documents no image input
 * gets none rather than a rejected argument.
 */
export async function prepareReferenceImages(
  sources: readonly ReferenceImageSource[],
  options: ReferenceImagePreparationOptions,
): Promise<PreparedReferenceImage[]> {
  const results: PreparedReferenceImage[] = [];

  for (const source of sources) {
    const extension = extensionOf(source.location);
    const mimeType = extension === "jpg" || extension === "jpeg" ? "image/jpeg" : extension ? `image/${extension}` : "application/octet-stream";

    if (!options.referenceInputSupported) {
      results.push({
        source: source.location,
        storedAssetId: null,
        mimeType,
        ready: false,
        reason: `${options.targetTool} does not document a reference-image input in this MCP build, so the image was not attached.`,
      });
      continue;
    }

    if (!extension) {
      results.push({
        source: source.location,
        storedAssetId: null,
        mimeType,
        ready: false,
        reason: `Unsupported image format. Use one of: ${SUPPORTED_REFERENCE_FORMATS.join(", ")}.`,
      });
      continue;
    }

    try {
      const stored = await options.storeImage({
        path: source.location,
        ...(source.caption ? { name: source.caption } : {}),
      });
      const error = mcpError(stored);
      if (error) {
        results.push({
          source: source.location,
          storedAssetId: null,
          mimeType,
          ready: false,
          reason: `Studio could not store this image: ${error}`,
        });
        continue;
      }

      const data = mcpData(stored);
      const assetId = extractAssetId(data);
      if (!assetId) {
        results.push({
          source: source.location,
          storedAssetId: null,
          mimeType,
          ready: false,
          reason:
            "Studio stored the image but returned no asset id, so it cannot be referenced safely.",
        });
        continue;
      }

      results.push({
        source: source.location,
        storedAssetId: assetId,
        mimeType,
        ready: true,
        reason: null,
      });
    } catch (cause) {
      results.push({
        source: source.location,
        storedAssetId: null,
        mimeType,
        ready: false,
        reason: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  return results;
}

function extractAssetId(data: unknown): string | null {
  if (data === null || typeof data !== "object") {
    return typeof data === "string" && data.trim() ? data.trim() : null;
  }
  const record = data as Record<string, unknown>;
  for (const key of ["asset_id", "assetId", "id", "texture_id", "image_id"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

/** Values to pass to the generation tool's reference-image argument. */
export function referenceArguments(
  prepared: readonly PreparedReferenceImage[],
  shape: ReferenceInputShape,
): Record<string, unknown> {
  const ready = prepared.filter((image) => image.ready && image.storedAssetId !== null);
  if (ready.length === 0) return {};
  const ids = ready.map((image) => image.storedAssetId);
  return { [shape.argument]: shape.multiple ? ids : ids[0] };
}
