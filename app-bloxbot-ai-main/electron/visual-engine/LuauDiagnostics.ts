import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

export const LUAU_DIAGNOSTICS_TOOL_NAME = "bloxbot_check_luau";

const MAX_SCRIPTS = 40;
const MAX_DEFINITIONS = 20;
const MAX_SOURCE_PER_SCRIPT = 250_000;
const MAX_TOTAL_SOURCE = 500_000;
const MAX_OUTPUT_CHARS = 100_000;
const TIMEOUT_MS = 30_000;

interface SourceFile {
  path: string;
  source: string;
}

interface TypeDefinition {
  package: string;
  source: string;
  sourceUrl: string | null;
}

interface DiagnosticInput {
  scripts: SourceFile[];
  definitions: TypeDefinition[];
  sourcemap: string | null;
}

interface AnalyzerResult {
  status: "no_diagnostics" | "diagnostics" | "not_testable" | "failed";
  exitCode: number | null;
  output: string;
  outputTruncated: boolean;
  note: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateInput(args: Record<string, unknown>): DiagnosticInput {
  if (Object.keys(args).some((key) => !["scripts", "definitions", "sourcemap"].includes(key))) {
    throw new TypeError("Only scripts, definitions, and sourcemap are accepted.");
  }
  if (!Array.isArray(args.scripts) || args.scripts.length < 1 || args.scripts.length > MAX_SCRIPTS) {
    throw new TypeError(`scripts must contain between 1 and ${MAX_SCRIPTS} source records.`);
  }
  let totalSource = 0;
  const scripts = args.scripts.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.path !== "string" || !entry.path.trim()) {
      throw new TypeError(`scripts[${index}] must include a non-empty path and source.`);
    }
    if (entry.path.length > 2048 || /[\r\n]/.test(entry.path)) {
      throw new TypeError(`scripts[${index}].path is invalid.`);
    }
    if (typeof entry.source !== "string") {
      throw new TypeError(`scripts[${index}].source must be a string.`);
    }
    if (entry.source.length > MAX_SOURCE_PER_SCRIPT) {
      throw new RangeError(`scripts[${index}].source exceeds the per-script limit.`);
    }
    totalSource += entry.source.length;
    if (totalSource > MAX_TOTAL_SOURCE) {
      throw new RangeError(`Combined source exceeds the ${MAX_TOTAL_SOURCE}-character limit.`);
    }
    return { path: entry.path.trim(), source: entry.source };
  });
  const rawDefinitions = args.definitions ?? [];
  if (!Array.isArray(rawDefinitions) || rawDefinitions.length > MAX_DEFINITIONS) {
    throw new TypeError(`definitions must contain no more than ${MAX_DEFINITIONS} records.`);
  }
  const definitions = rawDefinitions.map((entry, index): TypeDefinition => {
    if (
      !isRecord(entry) ||
      typeof entry.package !== "string" ||
      !/^@?[A-Za-z0-9._/-]{1,127}$/.test(entry.package) ||
      typeof entry.source !== "string" ||
      entry.source.length > MAX_SOURCE_PER_SCRIPT
    ) {
      throw new TypeError(`definitions[${index}] must include a valid package name and source.`);
    }
    totalSource += entry.source.length;
    if (totalSource > MAX_TOTAL_SOURCE) {
      throw new RangeError(`Combined scripts and definitions exceed ${MAX_TOTAL_SOURCE} characters.`);
    }
    let sourceUrl: string | null = null;
    if (entry.source_url !== undefined) {
      if (typeof entry.source_url !== "string" || entry.source_url.length > 2_048) {
        throw new TypeError(`definitions[${index}].source_url is invalid.`);
      }
      const url = new URL(entry.source_url);
      if (url.protocol !== "https:") {
        throw new TypeError(`definitions[${index}].source_url must use HTTPS.`);
      }
      sourceUrl = url.href;
    }
    return { package: entry.package, source: entry.source, sourceUrl };
  });
  let sourcemap: string | null = null;
  if (args.sourcemap !== undefined) {
    if (typeof args.sourcemap !== "string" || args.sourcemap.length > MAX_SOURCE_PER_SCRIPT) {
      throw new TypeError("sourcemap must be a JSON string within the supported size limit.");
    }
    try {
      JSON.parse(args.sourcemap);
    } catch {
      throw new TypeError("sourcemap must contain valid JSON.");
    }
    sourcemap = args.sourcemap;
  }
  return { scripts, definitions, sourcemap };
}

export function luauLspArgs(
  filePaths: readonly string[],
  definitions: readonly { package: string; path: string }[],
  sourcemapPath: string | null,
): string[] {
  return [
    "analyze",
    "--platform=roblox",
    ...definitions.flatMap(({ package: packageName, path }) => [
      "--definitions",
      `${packageName.startsWith("@") ? packageName : `@${packageName}`}=${path}`,
    ]),
    ...(sourcemapPath ? ["--sourcemap", sourcemapPath] : []),
    ...filePaths,
  ];
}

function runAnalyzer(
  filePaths: readonly string[],
  executable: string,
  argumentsList: readonly string[] = filePaths,
): Promise<AnalyzerResult> {
  return new Promise((resolve) => {
    let output = "";
    let outputTruncated = false;
    let spawnError: NodeJS.ErrnoException | null = null;
    let timedOut = false;
    const child = spawn(executable, [...argumentsList], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const append = (chunk: Buffer | string) => {
      const text = String(chunk);
      const remaining = MAX_OUTPUT_CHARS - output.length;
      if (remaining > 0) output += text.slice(0, remaining);
      if (text.length > remaining) outputTruncated = true;
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, TIMEOUT_MS);
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.once("error", (error: NodeJS.ErrnoException) => {
      spawnError = error;
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      const trimmedOutput = output.trim();
      if (spawnError?.code === "ENOENT") {
        resolve({
          status: "not_testable",
          exitCode: null,
          output: "",
          outputTruncated: false,
          note: `${executable} was not found on PATH; no real Luau diagnostics were run.`,
        });
        return;
      }
      if (spawnError) {
        resolve({
          status: "failed",
          exitCode: code,
          output: trimmedOutput,
          outputTruncated,
          note: `Could not start luau-analyze: ${spawnError.message}`,
        });
        return;
      }
      if (timedOut) {
        resolve({
          status: "failed",
          exitCode: code,
          output: trimmedOutput,
          outputTruncated,
          note: `luau-analyze exceeded the ${TIMEOUT_MS} ms time limit.`,
        });
        return;
      }
      resolve({
        status:
          code === 0 && !trimmedOutput
            ? "no_diagnostics"
            : trimmedOutput
              ? "diagnostics"
              : "failed",
        exitCode: code,
        output: trimmedOutput,
        outputTruncated,
        note:
          code === 0 && !trimmedOutput
            ? "luau-analyze completed with no reported diagnostics."
            : trimmedOutput
              ? "luau-analyze produced output; review it in the context of Roblox Studio types and runtime behavior."
              : `luau-analyze exited with code ${String(code)} and no diagnostic output.`,
      });
    });
  });
}

export const luauDiagnosticsTool: Tool = {
  name: LUAU_DIAGNOSTICS_TOOL_NAME,
  description:
    "Run a local Luau analyzer on supplied script source. When Roblox type definition packages are supplied, use luau-lsp analyze with the Roblox platform and optional Rojo sourcemap; otherwise use luau-analyze and report that Roblox APIs are not type-checked. The broker build-check wrapper reads named scripts from the selected live Studio first. This tool never executes source, discovers project files, or fetches definitions.",
  inputSchema: {
    type: "object",
    properties: {
      scripts: {
        type: "array",
        minItems: 1,
        maxItems: MAX_SCRIPTS,
        items: {
          type: "object",
          properties: {
            path: { type: "string", minLength: 1, maxLength: 2048 },
            source: { type: "string", maxLength: MAX_SOURCE_PER_SCRIPT },
          },
          required: ["path", "source"],
          additionalProperties: false,
        },
      },
      definitions: {
        type: "array",
        maxItems: MAX_DEFINITIONS,
        items: {
          type: "object",
          properties: {
            package: { type: "string", minLength: 1, maxLength: 128 },
            source: { type: "string", maxLength: MAX_SOURCE_PER_SCRIPT },
            source_url: { type: "string", maxLength: 2048 },
          },
          required: ["package", "source"],
          additionalProperties: false,
        },
      },
      sourcemap: { type: "string", maxLength: MAX_SOURCE_PER_SCRIPT },
    },
    required: ["scripts"],
    additionalProperties: false,
  },
};

function resultText(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export async function analyzeLuauDiagnosticsTool(
  args: Record<string, unknown>,
  executable = "luau-analyze",
): Promise<CallToolResult> {
  let directory: string | null = null;
  try {
    const { scripts, definitions, sourcemap } = validateInput(args);
    const temporaryDirectory = await mkdtemp(join(tmpdir(), "bloxbot-luau-check-"));
    directory = temporaryDirectory;
    const scriptPaths = await Promise.all(
      scripts.map(async (script, index) => {
        const path = join(temporaryDirectory, `script-${index + 1}.luau`);
        await writeFile(path, script.source, { encoding: "utf8", flag: "wx" });
        return path;
      }),
    );
    const definitionPaths = await Promise.all(
      definitions.map(async (definition, index) => {
        const path = join(temporaryDirectory, `definition-${index + 1}.d.luau`);
        await writeFile(path, definition.source, { encoding: "utf8", flag: "wx" });
        return { package: definition.package, path };
      }),
    );
    const sourcemapPath = sourcemap === null ? null : join(temporaryDirectory, "sourcemap.json");
    if (sourcemapPath && sourcemap !== null) {
      await writeFile(sourcemapPath, sourcemap, { encoding: "utf8", flag: "wx" });
    }
    const useRobloxTypes = definitions.length > 0;
    const analyzer = useRobloxTypes ? "luau-lsp" : "luau-analyze";
    const analyzerArguments = useRobloxTypes
      ? luauLspArgs(scriptPaths, definitionPaths, sourcemapPath)
      : scriptPaths;
    const analysis = await runAnalyzer(
      scriptPaths,
      useRobloxTypes ? "luau-lsp" : executable,
      analyzerArguments,
    );
    return resultText({
      tool: LUAU_DIAGNOSTICS_TOOL_NAME,
      status: analysis.status,
      analyzer,
      robloxTypesConfigured:
        useRobloxTypes &&
        (analysis.status === "no_diagnostics" || analysis.status === "diagnostics"),
      typeDefinitions: definitions.map(({ package: packageName, sourceUrl }) => ({
        package: packageName,
        sourceUrl,
      })),
      sourcemapProvided: sourcemap !== null,
      files: scripts.map(({ path }, index) => ({
        analyzerFile: `script-${index + 1}.luau`,
        projectPath: path,
      })),
      diagnostics: analysis.output,
      outputTruncated: analysis.outputTruncated,
      exitCode: analysis.exitCode,
      note: analysis.note,
      limitations: [
        "Only caller-supplied source, type definitions, and optional sourcemap were used; dependencies and unsupplied scripts were not loaded.",
        "Scripts are copied to generated temporary paths. The optional sourcemap is forwarded to luau-lsp, but BloxBot does not resolve Studio dot-notation paths to Rojo file paths or verify that the map covers these temporary files.",
        useRobloxTypes
          ? "Roblox API diagnostics depend on caller-supplied definitions accurately matching the target Studio API version; source URLs are labels and are not fetched or independently verified."
          : "Roblox engine and project-specific type definitions were not loaded, so this result is not Roblox API type validation.",
        "A clean analyzer run does not verify Roblox runtime behavior, replication, security, or playtest results.",
        "The source was written to temporary files for analysis only and was never executed.",
      ],
    });
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: error instanceof Error ? `Luau diagnostics failed: ${error.message}` : "Luau diagnostics failed.",
        },
      ],
    };
  } finally {
    if (directory) {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
