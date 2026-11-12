export interface FallbackAdvice {
  toolName: string;
  hasFallback: boolean;
  advice: string;
  suggestedAction?: "asset_manager" | "execute_luau" | "search_asset" | "manual_import" | "permissions";
}

export interface ServiceContext {
  blenderAvailable: boolean;
  blenderVersion: string | null;
  assetManagerRunning: boolean;
}

/**
 * Returns typed fallback guidance when an MCP tool is not available in the current
 * Roblox Studio MCP build.
 *
 * Rules:
 * 1. Never create fake implementations of Roblox MCP tools.
 * 2. Never silently replace an actual tool with an unrelated tool.
 * 3. Clearly explain alternatives and diagnostics.
 */
export function getToolFallbackAdvice(
  toolName: string,
  services: ServiceContext,
): FallbackAdvice {
  switch (toolName) {
    case "generate_mesh":
      if (services.blenderAvailable) {
        return {
          toolName,
          hasFallback: true,
          advice: `Studio MCP does not expose 'generate_mesh' in this build. When available, use bloxbot_generate_blender_asset for a bounded local architectural or prop profile, then inspect its task and quality report before manually importing the local GLB/FBX. It does not publish or alter Studio.`,
          suggestedAction: "asset_manager",
        };
      }
      return {
        toolName,
        hasFallback: true,
        advice:
          "Studio MCP does not expose 'generate_mesh' in this build. You can import existing OBJ/GLB meshes into BloxBot using the Asset Manager, or insert catalog meshes with insert_asset.",
        suggestedAction: "manual_import",
      };

    case "generate_scene":
    case "generate_procedural_model":
      return {
        toolName,
        hasFallback: true,
        advice:
          "Studio MCP does not expose scene generation in this build. BloxBot can programmatically build layouts and place instances using 'execute_luau' in the Edit datamodel.",
        suggestedAction: "execute_luau",
      };

    case "generate_material":
    case "generate_texture":
      return {
        toolName,
        hasFallback: true,
        advice:
          "Texture/material generation tools are not available in this Studio MCP build. Use standard Roblox PBR materials via MaterialService or find textures using 'search_asset'.",
        suggestedAction: "search_asset",
      };

    case "generate_avatar":
    case "auto_setup_avatar":
      return {
        toolName,
        hasFallback: true,
        advice:
          "Avatar generation is not available in this Studio build. Standard R15 and R6 character rigs can be cloned from StarterPlayer or inserted from AssetService.",
        suggestedAction: "execute_luau",
      };

    case "open_cloud_invoke":
      return {
        toolName,
        hasFallback: false,
        advice:
          "Open Cloud APIs are not enabled or require explicit authorization in Roblox Studio settings. Enable Open Cloud in Studio with appropriate scopes if needed.",
        suggestedAction: "permissions",
      };

    default:
      return {
        toolName,
        hasFallback: false,
        advice: `The tool '${toolName}' is not exposed by the current Roblox Studio MCP helper.`,
      };
  }
}
