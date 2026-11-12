export type AssetCategory =
  | "architecture"
  | "buildings"
  | "roads"
  | "vehicles"
  | "nature"
  | "furniture"
  | "props"
  | "characters"
  | "materials"
  | "textures"
  | "audio"
  | "animations"
  | "vfx";

export interface AssetLicense {
  type: "CC0" | "MIT" | "Roblox_Creator_Store_Free" | "Public_Domain";
  author: string;
  sourceUrl: string;
  commercialUseAllowed: boolean;
  attributionRequired: boolean;
}

export interface LibraryAssetEntry {
  id: string;
  name: string;
  category: AssetCategory;
  description: string;
  tags: string[];
  source: "poly_haven" | "ambient_cg" | "bloxbot_builtin" | "creator_store";
  license: AssetLicense;
  fileFormat: "obj" | "glb" | "fbx" | "png" | "jpg" | "rbxm" | "wav" | "mp3";
  fileSizeBytes: number;
  sha256: string;
  dimensionsStuds?: [number, number, number];
  triangleCount?: number;
  downloadUrl?: string;
  localPath?: string;
  cachedAt?: number;
}

/** No asset binaries with verified provenance and checksums are bundled. */
export const DEFAULT_LIBRARY_INDEX: readonly LibraryAssetEntry[] = [];

/**
 * Smart Local Asset Library.
 * Handles metadata caching, categorization, searching, and duplicate detection.
 */
export class SmartAssetLibrary {
  private readonly entries = new Map<string, LibraryAssetEntry>();
  private readonly shaIndex = new Map<string, string>(); // SHA256 -> id

  constructor(initialEntries: readonly LibraryAssetEntry[] = DEFAULT_LIBRARY_INDEX) {
    for (const entry of initialEntries) {
      this.addEntry(entry);
    }
  }

  addEntry(entry: LibraryAssetEntry): { added: boolean; duplicateId?: string } {
    if (!/^[\da-f]{64}$/i.test(entry.sha256)) {
      throw new TypeError("Asset SHA-256 must be 64 hexadecimal characters.");
    }
    const checksum = entry.sha256.toLowerCase();
    const existing = this.entries.get(entry.id);
    if (existing && existing.sha256.toLowerCase() !== checksum) {
      throw new Error(`Asset id '${entry.id}' is already registered with a different checksum.`);
    }
    if (this.shaIndex.has(checksum)) {
      const existingId = this.shaIndex.get(checksum);
      return { added: false, duplicateId: existingId };
    }

    this.entries.set(entry.id, entry);
    this.shaIndex.set(checksum, entry.id);
    return { added: true };
  }

  getEntry(id: string): LibraryAssetEntry | undefined {
    return this.entries.get(id);
  }

  hasSha(sha256: string): boolean {
    return this.shaIndex.has(sha256.toLowerCase());
  }

  async computeHash(content: string | Uint8Array): Promise<string> {
    const bytes =
      typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Searches the library index by keywords, category, and license filters.
   */
  search(query: {
    keyword?: string;
    category?: AssetCategory;
    commercialOnly?: boolean;
    maxTriangles?: number;
  }): LibraryAssetEntry[] {
    const keyword = query.keyword?.toLowerCase().trim();

    return Array.from(this.entries.values()).filter((entry) => {
      if (query.category && entry.category !== query.category) return false;
      if (query.commercialOnly && !entry.license.commercialUseAllowed) return false;
      if (
        query.maxTriangles &&
        entry.triangleCount !== undefined &&
        entry.triangleCount > query.maxTriangles
      ) {
        return false;
      }

      if (keyword) {
        const matchesName = entry.name.toLowerCase().includes(keyword);
        const matchesDesc = entry.description.toLowerCase().includes(keyword);
        const matchesTags = entry.tags.some((t) => t.toLowerCase().includes(keyword));
        if (!matchesName && !matchesDesc && !matchesTags) return false;
      }

      return true;
    });
  }

  listByCategory(category: AssetCategory): LibraryAssetEntry[] {
    return this.search({ category });
  }

  getAllEntries(): LibraryAssetEntry[] {
    return Array.from(this.entries.values());
  }
}
