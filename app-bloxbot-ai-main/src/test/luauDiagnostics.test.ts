import { describe, expect, it } from "vitest";
import {
  analyzeLuauDiagnosticsTool,
  LUAU_DIAGNOSTICS_TOOL_NAME,
  luauDiagnosticsTool,
  luauLspArgs,
} from "../../electron/visual-engine/LuauDiagnostics";

function textFrom(result: Awaited<ReturnType<typeof analyzeLuauDiagnosticsTool>>): string {
  const content = result.content?.find((item) => item.type === "text");
  return content && "text" in content ? content.text : "";
}

describe("Luau diagnostics", () => {
  it("advertises type definitions and the sourcemap at the same level accepted by the tool", () => {
    expect(luauDiagnosticsTool.name).toBe(LUAU_DIAGNOSTICS_TOOL_NAME);
    const schema = luauDiagnosticsTool.inputSchema as {
      properties: Record<string, unknown>;
    };
    expect(schema.properties).toHaveProperty("definitions");
    expect(schema.properties).toHaveProperty("sourcemap");
    expect(
      (schema.properties.scripts as { items: { properties: Record<string, unknown> } }).items
        .properties,
    ).not.toHaveProperty("definitions");
  });

  it("reports missing luau-analyze as not testable instead of claiming a pass", async () => {
    const result = await analyzeLuauDiagnosticsTool(
      { scripts: [{ path: "game.ServerScriptService.Main", source: "print('ok')" }] },
      "bloxbot-missing-luau-analyze-test-command",
    );
    const output = JSON.parse(textFrom(result)) as { status: string; note: string };

    expect(result.isError).not.toBe(true);
    expect(output.status).toBe("not_testable");
    expect(output.note).toContain("no real Luau diagnostics were run");
  });

  it("rejects malformed or oversized source input before starting an analyzer", async () => {
    const result = await analyzeLuauDiagnosticsTool(
      { scripts: [{ path: "game.Script", source: "x" }], arbitrary: true },
      "bloxbot-missing-luau-analyze-test-command",
    );

    expect(result.isError).toBe(true);
    expect(textFrom(result)).toContain("Only scripts, definitions, and sourcemap are accepted");
  });

  it("uses luau-lsp Roblox mode and explicit project definition packages", () => {
    expect(
      luauLspArgs(
        ["script-1.luau"],
        [{ package: "roblox", path: "roblox.d.luau" }],
        "sourcemap.json",
      ),
    ).toEqual([
      "analyze",
      "--platform=roblox",
      "--definitions",
      "@roblox=roblox.d.luau",
      "--sourcemap",
      "sourcemap.json",
      "script-1.luau",
    ]);
  });
});
