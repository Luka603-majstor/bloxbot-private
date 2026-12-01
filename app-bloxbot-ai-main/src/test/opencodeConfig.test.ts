import { describe, expect, it } from "vitest";

import {
  DEFAULT_SYSTEM_PROMPT,
  VISUAL_DEVELOPMENT_INSTRUCTIONS,
  withVisualDevelopmentInstructions,
} from "@/lib/systemPrompt";
import {
  createOpenCodeConfig,
  studioMcpCommand,
  withSystemPrompt,
} from "../../electron/opencodeConfig";

const broker = { url: "http://127.0.0.1:43210/mcp" };

describe("Studio MCP command", () => {
  it("resolves cmd.exe through ComSpec instead of PATH on Windows", () => {
    expect(
      studioMcpCommand("win32", {
        localAppData: "C:\\Users\\User\\AppData\\Local",
        comSpec: "C:\\WINDOWS\\system32\\cmd.exe",
      }),
    ).toEqual([
      "C:\\WINDOWS\\system32\\cmd.exe",
      "/c",
      "C:\\Users\\User\\AppData\\Local\\Roblox\\mcp.bat",
    ]);
  });

  it("falls back to SystemRoot, then C:\\Windows, when ComSpec is missing", () => {
    expect(studioMcpCommand("win32", { systemRoot: "D:\\Windows" })[0]).toBe(
      "D:\\Windows\\System32\\cmd.exe",
    );
    expect(studioMcpCommand("win32")[0]).toBe("C:\\Windows\\System32\\cmd.exe");
  });
});

describe("OpenCode configuration", () => {
  it("does not install third-party authentication plugins by default", () => {
    expect(createOpenCodeConfig(broker)).not.toHaveProperty("plugin");
  });

  it("registers bounded specialist agents without granting them tool access", () => {
    const config = createOpenCodeConfig(broker);
    const specialists = Object.entries(config.agents).filter(([id]) => id !== "studio");

    expect(specialists).toHaveLength(12);
    for (const [, agent] of specialists) {
      expect(agent.mode).toBe("subagent");
      expect(agent.steps).toBe(6);
      expect(agent.permission).toEqual({ "*": "deny" });
    }
  });
});

describe("system prompt", () => {
  it("uses the default until the user has written their own", () => {
    expect(createOpenCodeConfig(broker).agents.studio.system).toBe(
      withVisualDevelopmentInstructions(DEFAULT_SYSTEM_PROMPT),
    );
    expect(createOpenCodeConfig(broker, null).agents.studio.system).toBe(
      withVisualDevelopmentInstructions(DEFAULT_SYSTEM_PROMPT),
    );
    expect(createOpenCodeConfig(broker, "Be brief.").agents.studio.system).toBe(
      withVisualDevelopmentInstructions("Be brief."),
    );
  });

  it("appends the versioned visual guidance to custom instructions without replacing them", () => {
    const prompt = withVisualDevelopmentInstructions("Keep responses concise.");
    expect(prompt).toContain("Keep responses concise.");
    expect(prompt).toContain(VISUAL_DEVELOPMENT_INSTRUCTIONS);
    expect(prompt).toContain("LUAU QUALITY");
    expect(prompt).toContain("DOCUMENTATION RESEARCH");
    expect(prompt).toContain("TASK PIPELINE ENFORCEMENT");
    expect(prompt).toContain("LUAU CHANGE IMPACT");
    expect(prompt).toContain("AUTOMATED STUDIO TESTING");
    expect(prompt).toContain("CLEAR CREATION BRIEFS");
    expect(prompt).toContain("MODEL QUALITY GATE");
    expect(prompt).toContain("CURRENT LUAU AND REAL DIAGNOSTICS");
    expect(prompt).toContain("PRODUCTION ACCEPTANCE");
    expect(withVisualDevelopmentInstructions(prompt)).toBe(prompt);
  });

  it("swaps only the prompt in a written config, and resets it", () => {
    const written = JSON.stringify(createOpenCodeConfig(broker));
    const custom = JSON.parse(withSystemPrompt(written, "Be brief."));
    expect(custom.agents.studio.system).toBe(withVisualDevelopmentInstructions("Be brief."));
    expect(custom.mcp.servers["roblox-studio"].url).toBe(broker.url);

    const reset = JSON.parse(withSystemPrompt(JSON.stringify(custom), null));
    expect(reset.agents.studio.system).toBe(
      withVisualDevelopmentInstructions(DEFAULT_SYSTEM_PROMPT),
    );
  });
});
