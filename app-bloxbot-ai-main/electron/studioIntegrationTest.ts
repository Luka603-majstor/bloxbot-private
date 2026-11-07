import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { CallStudioTool } from "./studioQueries";

const TEST_MARKER = "BLOXBOT_ROBLOX_PLAY_TEST_OK";

const TEST_SCRIPT = `
local RunService = game:GetService("RunService")
if not RunService:IsRunning() then
  error("Start Play mode in Roblox Studio before running this test.")
end
local Players = game:GetService("Players")
local player = Players:GetPlayers()[1]
if not player then error("No player is available in the active Play session.") end
local folder = Instance.new("Folder")
folder.Name = "BloxBotTemporaryIntegrationTest"
folder.Parent = workspace
local screen = nil
local ok, failure = pcall(function()
  local part = Instance.new("Part")
  part.Name = "ParticleFixture"
  part.Anchored = true
  part.Parent = folder
  local attachment = Instance.new("Attachment")
  attachment.Name = "ParticleAttachment"
  attachment.Parent = part
  local emitter = Instance.new("ParticleEmitter")
  emitter.Name = "SmokeTestEmitter"
  emitter.Enabled = true
  emitter.Rate = 4
  emitter.Lifetime = NumberRange.new(0.5, 1)
  emitter.Parent = attachment
  assert(emitter:IsA("ParticleEmitter") and emitter.Enabled and emitter.Rate == 4)
  screen = Instance.new("ScreenGui")
  screen.Name = "BloxBotTemporaryIntegrationTest"
  screen.ResetOnSpawn = false
  screen.Parent = player:WaitForChild("PlayerGui", 5)
  assert(screen.Parent ~= nil)
  local button = Instance.new("TextButton")
  button.Name = "VerifiedButton"
  button.Size = UDim2.fromOffset(160, 40)
  button.Text = "BloxBot UI test"
  button.Parent = screen
  assert(button:IsA("TextButton") and button.Parent == screen)
end)
if screen then screen:Destroy() end
folder:Destroy()
if not ok then error(tostring(failure)) end
return "${TEST_MARKER}: ParticleEmitter and PlayerGui TextButton verified in Play mode; temporary instances removed."
`;

function resultText(result: CallToolResult): string {
  return (result.content ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
}

export async function runRobloxRuntimeTest(
  callTool: CallStudioTool,
  studioId: string,
): Promise<{ verified: boolean; message: string }> {
  const result = await callTool("execute_luau", {
    studio_id: studioId,
    datamodel_type: "Play",
    code: TEST_SCRIPT,
  });
  const text = resultText(result);
  if (result.isError === true) {
    throw new Error(text || "Roblox Studio rejected the runtime test.");
  }
  if (!text.includes(TEST_MARKER)) {
    throw new Error(`Studio did not return the runtime test verification marker. ${text.slice(0, 500)}`);
  }
  return {
    verified: true,
    message: "ParticleEmitter and UI fixture passed in the active Play session; temporary instances were removed.",
  };
}
