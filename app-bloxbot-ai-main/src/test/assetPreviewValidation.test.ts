import { describe, expect, it } from "vitest";

import {
  MAX_MANAGED_GLB_PREVIEW_BYTES,
  managedGlbPreviewError,
} from "../../electron/services/assetPreviewValidation";

function glbWithJson(document: string): Uint8Array {
  const json = new TextEncoder().encode(document);
  const jsonChunkLength = Math.ceil(json.byteLength / 4) * 4;
  const bytes = new Uint8Array(20 + jsonChunkLength);
  const view = new DataView(bytes.buffer);
  bytes.set([0x67, 0x6c, 0x54, 0x46], 0);
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.byteLength, true);
  view.setUint32(12, jsonChunkLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(json, 20);
  bytes.fill(0x20, 20 + json.byteLength);
  return bytes;
}

const validGlb = () => glbWithJson('{"asset":{"version":"2.0"},"meshes":[{}]}');

describe("managed GLB preview validation", () => {
  it("accepts a structurally valid glTF 2.0 mesh", () => {
    expect(managedGlbPreviewError("house.glb", validGlb())).toBeNull();
  });

  it("rejects a wrong file type, oversize data, and invalid GLB headers", () => {
    const bytes = validGlb();
    expect(managedGlbPreviewError("house.fbx", bytes)).toContain("not a GLB");
    expect(
      managedGlbPreviewError("large.glb", new Uint8Array(MAX_MANAGED_GLB_PREVIEW_BYTES + 1)),
    ).toContain("20 MiB");
    const badHeader = bytes.slice();
    new DataView(badHeader.buffer).setUint32(8, 24, true);
    expect(managedGlbPreviewError("house.glb", badHeader)).toContain("declared file size");
  });

  it("rejects invalid JSON and glTF documents without mesh geometry", () => {
    const bytes = validGlb();
    bytes.fill(0x20, 20);
    expect(managedGlbPreviewError("empty.glb", bytes)).toContain("not valid JSON");

    const emptyModel = glbWithJson('{"asset":{"version":"2.0"},"meshes":[]}');
    expect(managedGlbPreviewError("empty-model.glb", emptyModel)).toContain("mesh document");
  });
});
