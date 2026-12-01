import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

export const LUAU_IMPACT_ANALYSIS_TOOL_NAME = "bloxbot_analyze_luau_impact";

const MAX_SCRIPTS = 40;
const MAX_SOURCE_PER_SCRIPT = 250_000;
const MAX_TOTAL_SOURCE = 500_000;
const MAX_FOCUS_PATHS = 20;

interface ScriptInput {
  path: string;
  source: string;
}

interface RequireReference {
  expression: string;
  moduleName: string | null;
  line: number;
  resolvedCandidates: string[];
}

interface AnalyzedScript {
  path: string;
  dependsOn: RequireReference[];
  services: string[];
  remoteApis: Array<{ variable: string | null; api: string; line: number }>;
  declaredFunctions: Array<{ name: string; line: number }>;
}

interface MultiplayerSecurityReview {
  path: string;
  runtime: "server_candidate" | "client_candidate" | "unknown";
  serverRemoteHandlers: Array<{
    api: string;
    line: number;
    evidence: {
      inputValidation: boolean;
      authorization: boolean;
      rateLimiting: boolean;
    };
  }>;
  persistenceCalls: Array<{
    api: string;
    line: number;
    retryOrErrorHandlingCandidate: boolean;
  }>;
  clientRemoteCalls: Array<{ api: string; line: number }>;
}

export const luauImpactAnalysisTool: Tool = {
  name: LUAU_IMPACT_ANALYSIS_TOOL_NAME,
  description:
    "Read the named scripts from the selected live Studio, then analyze candidate ModuleScript dependencies, remote call sites, server/client security review signals, persistence calls, and functions. Include focus_paths for scripts being changed. Caller-provided source is not accepted. Security signals are heuristic review prompts, not a vulnerability finding or safety certification. Static analysis never executes code and does not prove complete call graphs or runtime behavior.",
  inputSchema: {
    type: "object",
    properties: {
      studio_id: { type: "string", minLength: 1, maxLength: 512 },
      scripts: {
        type: "array",
        minItems: 1,
        maxItems: MAX_SCRIPTS,
        items: {
          type: "object",
          properties: {
            path: { type: "string", minLength: 1, maxLength: 2048 },
          },
          required: ["path"],
          additionalProperties: false,
        },
      },
      focus_paths: {
        type: "array",
        minItems: 1,
        maxItems: MAX_FOCUS_PATHS,
        items: { type: "string", minLength: 1, maxLength: 2048 },
      },
    },
    required: ["studio_id", "scripts"],
    additionalProperties: false,
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function maskComments(source: string): string {
  const chars = source.split("");
  let index = 0;
  while (index < source.length) {
    if (source.startsWith("--", index)) {
      const longOpen = source.slice(index + 2).match(/^\[(=*)\[/);
      if (longOpen) {
        const close = `]${longOpen[1]}]`;
        const start = index;
        const bodyStart = index + 2 + longOpen[0].length;
        const closeIndex = source.indexOf(close, bodyStart);
        const end = closeIndex < 0 ? source.length : closeIndex + close.length;
        for (let cursor = start; cursor < end; cursor += 1) {
          if (chars[cursor] !== "\n" && chars[cursor] !== "\r") chars[cursor] = " ";
        }
        index = end;
        continue;
      }
      const end = source.indexOf("\n", index);
      const limit = end < 0 ? source.length : end;
      for (let cursor = index; cursor < limit; cursor += 1) {
        if (chars[cursor] !== "\r") chars[cursor] = " ";
      }
      index = limit;
      continue;
    }

    const char = source[index];
    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") {
          index += 2;
        } else if (source[index] === quote) {
          index += 1;
          break;
        } else {
          index += 1;
        }
      }
      continue;
    }
    if (char === "[") {
      const longOpen = source.slice(index).match(/^\[(=*)\[/);
      if (longOpen) {
        const close = `]${longOpen[1]}]`;
        const closeIndex = source.indexOf(close, index + longOpen[0].length);
        index = closeIndex < 0 ? source.length : closeIndex + close.length;
        continue;
      }
    }
    index += 1;
  }
  return chars.join("");
}

function maskStrings(source: string): string {
  const chars = source.split("");
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      const start = index;
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") {
          index += 2;
        } else if (source[index] === quote) {
          index += 1;
          break;
        } else {
          index += 1;
        }
      }
      for (let cursor = start; cursor < index; cursor += 1) {
        if (chars[cursor] !== "\n" && chars[cursor] !== "\r") chars[cursor] = " ";
      }
      continue;
    }
    if (char === "[") {
      const longOpen = source.slice(index).match(/^\[(=*)\[/);
      if (longOpen) {
        const close = `]${longOpen[1]}]`;
        const closeIndex = source.indexOf(close, index + longOpen[0].length);
        const end = closeIndex < 0 ? source.length : closeIndex + close.length;
        for (let cursor = index; cursor < end; cursor += 1) {
          if (chars[cursor] !== "\n" && chars[cursor] !== "\r") chars[cursor] = " ";
        }
        index = end;
        continue;
      }
    }
    index += 1;
  }
  return chars.join("");
}

function basename(path: string): string {
  return path.split(/[./\\]/).filter(Boolean).at(-1)?.toLowerCase() ?? "";
}

function lineAt(source: string, index: number): number {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (source.charCodeAt(cursor) === 10) line += 1;
  }
  return line;
}

function analyzeScript(script: ScriptInput, knownPaths: readonly string[]): AnalyzedScript {
  const sourceWithoutComments = maskComments(script.source);
  const code = maskStrings(sourceWithoutComments);
  const dependsOn: RequireReference[] = [];
  const requirePattern = /\brequire\s*\(\s*([^)]+?)\s*\)/g;
  for (const match of code.matchAll(requirePattern)) {
    const expression = match[1]?.trim();
    if (!expression) continue;
    const moduleName = expression.match(/([A-Za-z_]\w*)\s*$/)?.[1] ?? null;
    const candidates = moduleName
      ? knownPaths.filter((path) => basename(path) === moduleName.toLowerCase())
      : [];
    dependsOn.push({
      expression: expression.slice(0, 300),
      moduleName,
      line: lineAt(code, match.index ?? 0),
      resolvedCandidates: candidates,
    });
  }

  const services = Array.from(
    new Set(
      Array.from(
        sourceWithoutComments.matchAll(/game\s*:\s*GetService\s*\(\s*["']([A-Za-z0-9_]+)["']\s*\)/g),
        (match) => match[1],
      ).filter((service): service is string => service !== undefined),
    ),
  ).sort();

  const remoteApis: AnalyzedScript["remoteApis"] = [];
  const remotePattern =
    /\b(?:(?<variable>[A-Za-z_]\w*)\s*\.\s*)?(?<api>OnServerEvent|OnClientEvent|OnServerInvoke|OnClientInvoke|FireServer|FireClient|InvokeServer|InvokeClient)\b/g;
  for (const match of code.matchAll(remotePattern)) {
    const api = match.groups?.api;
    if (!api) continue;
    remoteApis.push({
      variable: match.groups?.variable ?? null,
      api,
      line: lineAt(code, match.index ?? 0),
    });
  }

  const declaredFunctions: AnalyzedScript["declaredFunctions"] = [];
  const functionPattern =
    /\b(?:local\s+)?function\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)|\blocal\s+([A-Za-z_]\w*)\s*=\s*function\b/g;
  for (const match of code.matchAll(functionPattern)) {
    const name = match[1] ?? match[2];
    if (name) declaredFunctions.push({ name, line: lineAt(code, match.index ?? 0) });
  }

  return { path: script.path, dependsOn, services, remoteApis, declaredFunctions };
}

function normalizePath(path: string): string {
  return path.trim().replace(/^game[./]/i, "").replace(/[\\/]+/g, ".").toLowerCase();
}

function multiplayerSecurityReview(script: ScriptInput): MultiplayerSecurityReview {
  const code = maskStrings(maskComments(script.source));
  const normalizedPath = normalizePath(script.path);
  const clientCandidate =
    /\b(starterplayerscripts|startercharacterscripts|startergui|playergui|replicatedfirst|localscript|client)\b/i.test(
      normalizedPath,
    );
  const serverCandidate =
    /\b(serverscriptservice|serverstorage|serverscript|server)\b/i.test(normalizedPath);
  const runtime =
    clientCandidate && !serverCandidate
      ? "client_candidate"
      : serverCandidate && !clientCandidate
        ? "server_candidate"
        : "unknown";

  const handlerPattern = /\bOnServerEvent\s*:\s*Connect\s*\(\s*function\s*\(/g;
  const handlerMatches = Array.from(code.matchAll(handlerPattern));
  const serverRemoteHandlers = handlerMatches.map((match, index) => {
    const start = match.index ?? 0;
    const nextStart = handlerMatches[index + 1]?.index ?? code.length;
    const handler = code.slice(start, Math.min(nextStart, start + 4_000));
    const api = match[0].match(/\bOnServerEvent\b/)?.[0] ?? "OnServerEvent";
    return {
      api,
      line: lineAt(code, start),
      evidence: {
        inputValidation:
          /\b(typeof|type)\s*\(|\bIsA\s*\(|\bmath\.clamp\s*\(|\bassert\s*\(|\btonumber\s*\(/.test(
            handler,
          ) || /\bif\b[\s\S]{0,160}(?:<|>|~=|==)/.test(handler),
        authorization:
          /\b(?:IsInGroup|GetRankInGroup|GetRoleInGroup)\s*\(|\b(?:owner|ownership|permission|authorized|admin|creator)\b/i.test(
            handler,
          ) || /\bplayer\.UserId\s*(?:==|~=|<=|>=|<|>)/i.test(handler),
        rateLimiting:
          /\b(os\.clock|tick|time)\s*\(|\b(cooldown|debounce|rate.?limit|lastRequest|lastCall)\b/i.test(
            handler,
          ),
      },
    };
  });

  const persistenceCalls: MultiplayerSecurityReview["persistenceCalls"] = [];
  for (const match of code.matchAll(/\b(GetAsync|SetAsync|UpdateAsync|IncrementAsync|RemoveAsync)\s*\(/g)) {
    const api = match[1];
    if (!api) continue;
    const offset = match.index ?? 0;
    const neighborhood = code.slice(Math.max(0, offset - 1_000), Math.min(code.length, offset + 1_000));
    persistenceCalls.push({
      api,
      line: lineAt(code, offset),
      retryOrErrorHandlingCandidate: /\bpcall\s*\(|\bxpcall\s*\(/.test(neighborhood),
    });
  }

  const clientRemoteCalls =
    runtime === "client_candidate"
      ? Array.from(code.matchAll(/\b(FireServer|InvokeServer)\s*\(/g)).flatMap((match) => {
          const api = match[1];
          return api ? [{ api, line: lineAt(code, match.index ?? 0) }] : [];
        })
      : [];

  return { path: script.path, runtime, serverRemoteHandlers, persistenceCalls, clientRemoteCalls };
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export function analyzeLuauImpactTool(args: Record<string, unknown>): CallToolResult {
  try {
    if (Object.keys(args).some((key) => key !== "scripts" && key !== "focus_paths")) {
      throw new TypeError("Only scripts and focus_paths are accepted.");
    }
    if (!Array.isArray(args.scripts) || args.scripts.length < 1 || args.scripts.length > MAX_SCRIPTS) {
      throw new TypeError(`scripts must contain between 1 and ${MAX_SCRIPTS} script records.`);
    }
    let totalSource = 0;
    const paths = new Set<string>();
    const scripts = args.scripts.map((value, index): ScriptInput => {
      if (!isRecord(value) || typeof value.path !== "string" || !value.path.trim()) {
        throw new TypeError(`scripts[${index}] must include a non-empty path and source.`);
      }
      if (typeof value.source !== "string") {
        throw new TypeError(`scripts[${index}].source must be a string.`);
      }
      const path = value.path.trim();
      if (path.length > 2048 || /[\r\n]/.test(path)) {
        throw new TypeError(`scripts[${index}].path is invalid.`);
      }
      const normalized = normalizePath(path);
      if (paths.has(normalized)) throw new TypeError(`Duplicate script path: ${path}.`);
      paths.add(normalized);
      if (value.source.length > MAX_SOURCE_PER_SCRIPT) {
        throw new RangeError(`scripts[${index}].source exceeds the per-script analysis limit.`);
      }
      totalSource += value.source.length;
      if (totalSource > MAX_TOTAL_SOURCE) {
        throw new RangeError(`Combined source exceeds the ${MAX_TOTAL_SOURCE}-character analysis limit.`);
      }
      return { path, source: value.source };
    });
    const focusPaths =
      args.focus_paths === undefined
        ? scripts.slice(0, MAX_FOCUS_PATHS).map(({ path }) => path)
        : args.focus_paths;
    if (
      !Array.isArray(focusPaths) ||
      focusPaths.length < 1 ||
      focusPaths.length > MAX_FOCUS_PATHS ||
      !focusPaths.every((path) => typeof path === "string" && path.trim())
    ) {
      throw new TypeError(`focus_paths must contain between 1 and ${MAX_FOCUS_PATHS} non-empty paths.`);
    }
    const knownPaths = scripts.map(({ path }) => path);
    const analyzed = scripts.map((script) => analyzeScript(script, knownPaths));
    const securityReview = scripts.map(multiplayerSecurityReview);
    const focusResults = focusPaths.map((focusPath) => {
      const focus = scripts.find(
        ({ path }) => normalizePath(path) === normalizePath(focusPath as string),
      );
      if (!focus) throw new TypeError(`focus_paths includes a script not present in scripts: ${focusPath}`);
      const moduleName = basename(focus.path);
      const affected = analyzed.flatMap((script) => {
        if (normalizePath(script.path) === normalizePath(focus.path)) return [];
        const references = script.dependsOn.filter(
          (reference) => reference.moduleName?.toLowerCase() === moduleName,
        );
        if (references.length === 0) return [];
        return [
          {
            path: script.path,
            evidence: references.map(({ expression, line, resolvedCandidates }) => ({
              expression,
              line,
              resolution: resolvedCandidates.length === 1 ? "unique_candidate" : "ambiguous_candidate",
            })),
          },
        ];
      });
      return { path: focus.path, candidateConsumers: affected };
    });

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              analysisType: "bounded_static_candidate_analysis",
              scripts: analyzed,
              focus: focusResults,
              multiplayerSecurityReview: {
                scripts: securityReview,
                requiredManualChecks: [
                  "Confirm consequential state changes are server-owned and never trusted from client arguments.",
                  "Validate remote payload types, sizes, bounds, ownership, permissions, and current game state.",
                  "Confirm rate limits are per-player and enforced on the server for expensive or reward-bearing requests.",
                  "Review persistence key ownership, retries, failure handling, and safe UpdateAsync semantics against live code.",
                  "Compare client remote calls with their actual server handlers; only the supplied scripts were analyzed.",
                ],
                limitations: [
                  "Detected patterns are candidate evidence only; their presence does not prove correct validation.",
                  "Missing patterns are review prompts, not proof of an exploitable vulnerability.",
                  "File paths and bounded text matching may misclassify runtime ownership and control flow.",
                  "No script was executed, and no Roblox server or client behavior was tested.",
                ],
              },
              limitations: [
                "Only scripts returned by live script_read calls were analyzed; use Studio script search/grep to discover additional files.",
                "Module names may be ambiguous and require expressions are not fully resolved by Luau semantics.",
                "This is not a complete call graph, type checker, security certification, or runtime test.",
                "Source is treated as untrusted text and is never executed.",
              ],
            },
            null,
            2,
          ),
        },
      ],
    };
  } catch (cause) {
    return errorResult(
      cause instanceof Error ? `Luau impact analysis failed: ${cause.message}` : "Luau impact analysis failed.",
    );
  }
}
