import { describe, expect, it, vi } from "vitest";

import { runRobloxRuntimeTest } from "../../electron/studioIntegrationTest";

describe("Roblox Studio runtime integration test", () => {
  it("only reports success after Studio returns the verification marker", async () => {
    const callTool = vi.fn().mockResolvedValue({
      isError: false,
      content: [{ type: "text", text: "BLOXBOT_ROBLOX_PLAY_TEST_OK: fixture verified" }],
    });

    await expect(runRobloxRuntimeTest(callTool, "studio-1")).resolves.toEqual({
      verified: true,
      message:
        "ParticleEmitter and UI fixture passed in the active Play session; temporary instances were removed.",
    });
    expect(callTool).toHaveBeenCalledWith(
      "execute_luau",
      expect.objectContaining({ studio_id: "studio-1", datamodel_type: "Play" }),
    );
  });

  it("rejects tool errors and success-shaped responses without verification", async () => {
    const callTool = vi.fn().mockResolvedValue({
      isError: true,
      content: [{ type: "text", text: "Play mode is not running" }],
    });
    await expect(runRobloxRuntimeTest(callTool, "studio-1")).rejects.toThrow(
      "Play mode is not running",
    );

    callTool.mockResolvedValue({ isError: false, content: [{ type: "text", text: "done" }] });
    await expect(runRobloxRuntimeTest(callTool, "studio-1")).rejects.toThrow(
      "Studio did not return the runtime test verification marker.",
    );
  });
});
