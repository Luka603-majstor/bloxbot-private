import type {
  AssetCategory,
  LibraryAssetEntry,
} from "../../electron/visual-engine/library/SmartAssetLibrary";
import {
  DEFAULT_LIBRARY_INDEX,
  SmartAssetLibrary,
} from "../../electron/visual-engine/library/SmartAssetLibrary";
import {
  generateControlledVariations,
  type PlacementVariation,
  REALISTIC_SURFACE_PRESETS,
  validateBuildingComposition,
  validateEnvironmentComposition,
} from "../../electron/visual-engine/planner/RealisticEnvironmentRules";
import type {
  AssetDecisionStrategy,
  BuildingSpecification,
  EnvironmentSpecification,
  MaterialSpecification,
  RealismLevel,
  VisualAssetRequest,
  VisualScenePlan,
} from "../../electron/visual-engine/planner/VisualPlanTypes";
import {
  detectPromptCategory,
  type EnhancedPrompt,
  enhanceVisualPrompt,
  type PromptTemplateCategory,
} from "../../electron/visual-engine/planner/VisualPromptIntelligence";
import {
  type ScenePlanningOptions,
  VisualScenePlanner,
} from "../../electron/visual-engine/planner/VisualScenePlanner";

export {
  SmartAssetLibrary,
  DEFAULT_LIBRARY_INDEX,
  VisualScenePlanner,
  enhanceVisualPrompt,
  detectPromptCategory,
  generateControlledVariations,
  REALISTIC_SURFACE_PRESETS,
  validateBuildingComposition,
  validateEnvironmentComposition,
  type AssetCategory,
  type LibraryAssetEntry,
  type EnhancedPrompt,
  type PromptTemplateCategory,
  type ScenePlanningOptions,
  type PlacementVariation,
  type VisualScenePlan,
  type BuildingSpecification,
  type EnvironmentSpecification,
  type MaterialSpecification,
  type RealismLevel,
  type VisualAssetRequest,
  type AssetDecisionStrategy,
};
