export const BLENDER_ASSET_PROFILES = [
  "modern_house",
  "european_house",
  "apartment_block",
  "villa",
  "suburban_house",
  "shopping_center",
  "restaurant",
  "cafe",
  "supermarket",
  "hotel",
  "gas_station",
  "office",
  "factory",
  "warehouse",
  "workshop",
  "parking_structure",
  "industrial_storage",
  "street_lamp",
  "bench",
  "sign",
  "crate",
  "tree",
] as const;

export const BLENDER_ASSET_STYLES = [
  "modern",
  "european",
  "traditional",
  "industrial",
  "urban",
  "rustic",
] as const;

export const BLENDER_ASSET_FEATURES = [
  "balconies",
  "chimney",
  "awnings",
  "signage",
  "loading_dock",
  "garage_doors",
  "canopy",
  "roof_tiles",
  "gutters",
  "air_conditioning",
  "solar_panels",
  "entrance_steps",
  "parking_bays",
] as const;

export type BlenderAssetProfile = (typeof BLENDER_ASSET_PROFILES)[number];
export type BlenderAssetStyle = (typeof BLENDER_ASSET_STYLES)[number];
export type BlenderAssetFeature = (typeof BLENDER_ASSET_FEATURES)[number];

export const BLENDER_PROFILE_FLOORS: Partial<Record<BlenderAssetProfile, number>> = {
  apartment_block: 5,
  hotel: 6,
  office: 6,
  parking_structure: 4,
};

export const BLENDER_PROP_PROFILES: ReadonlySet<BlenderAssetProfile> = new Set([
  "street_lamp",
  "bench",
  "sign",
  "crate",
  "tree",
]);
