export const MAX_MANAGED_GLB_PREVIEW_BYTES = 20 * 1024 * 1024;
const GLB_JSON_CHUNK_TYPE = 0x4e4f534a;

export function managedGlbPreviewError(fileName: string, bytes: Uint8Array): string | null {
  if (!fileName.toLowerCase().endsWith(".glb")) {
    return "The requested asset is not a GLB model.";
  }
  if (bytes.byteLength < 24 || bytes.byteLength > MAX_MANAGED_GLB_PREVIEW_BYTES) {
    return "The GLB preview must be between 24 bytes and 20 MiB.";
  }
  if (bytes[0] !== 0x67 || bytes[1] !== 0x6c || bytes[2] !== 0x54 || bytes[3] !== 0x46) {
    return "Invalid GLB signature.";
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.byteLength) {
    return "The GLB version or declared file size is invalid.";
  }
  const jsonChunkLength = view.getUint32(12, true);
  if (
    view.getUint32(16, true) !== GLB_JSON_CHUNK_TYPE ||
    jsonChunkLength < 2 ||
    jsonChunkLength % 4 !== 0 ||
    jsonChunkLength > bytes.byteLength - 20
  ) {
    return "The GLB JSON chunk is invalid.";
  }

  try {
    const jsonBytes = bytes.subarray(20, 20 + jsonChunkLength);
    const document: unknown = JSON.parse(new TextDecoder().decode(jsonBytes).trim());
    if (
      document === null ||
      typeof document !== "object" ||
      !("asset" in document) ||
      document.asset === null ||
      typeof document.asset !== "object" ||
      !("version" in document.asset) ||
      document.asset.version !== "2.0" ||
      !("meshes" in document) ||
      !Array.isArray(document.meshes) ||
      document.meshes.length === 0
    ) {
      return "The GLB does not contain a valid glTF 2.0 mesh document.";
    }
  } catch {
    return "The GLB JSON chunk is not valid JSON.";
  }

  return null;
}
