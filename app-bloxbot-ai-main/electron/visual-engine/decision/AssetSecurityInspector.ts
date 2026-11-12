export interface SecurityIssue {
  severity: "high" | "medium" | "low";
  type: "obfuscated_code" | "unauthorized_remote" | "dynamic_execution" | "suspicious_require" | "malicious_script";
  message: string;
  sourceSnippet?: string;
}

export interface SecurityInspectionReport {
  /** Heuristic only: true means no listed high-severity pattern was found, not that the script is safe. */
  safeToUse: boolean;
  scriptCount: number;
  hasExecutableCode: boolean;
  issues: SecurityIssue[];
  sanitized: boolean;
}

/** Suspicious code patterns in Roblox third-party free models */
const SUSPICIOUS_PATTERNS: readonly {
  pattern: RegExp;
  severity: SecurityIssue["severity"];
  type: SecurityIssue["type"];
  message: string;
}[] = [
  {
    pattern: /\bloadstring\s*\(/i,
    severity: "high",
    type: "dynamic_execution",
    message: "Uses loadstring() to execute arbitrary dynamic code, common in backdoor infections.",
  },
  {
    pattern: /\brequire\s*\(\s*\d{6,}\s*\)/i,
    severity: "high",
    type: "suspicious_require",
    message: "Requires an external unverified third-party asset ID, often used to inject hidden server backdoors.",
  },
  {
    pattern: /getfenv|setfenv/i,
    severity: "medium",
    type: "malicious_script",
    message: "Accesses or manipulates the Lua environment table (getfenv/setfenv).",
  },
  {
    pattern: /\\(?:[0-9]{3}){4,}/,
    severity: "high",
    type: "obfuscated_code",
    message: "Contains densely byte-obfuscated string sequences.",
  },
  {
    pattern: /string\.reverse\s*\(\s*["'](?:tpth|eriuqer|gnirtsdaol)/i,
    severity: "high",
    type: "obfuscated_code",
    message: "Uses string.reverse() obfuscation to conceal HTTP or execution APIs.",
  },
  {
    pattern: /HttpService:(?:PostAsync|RequestAsync|GetAsync)/i,
    severity: "medium",
    type: "unauthorized_remote",
    message: "Initiates outbound external HTTP requests from inside an imported model.",
  },
];

/**
 * Inspects third-party models or Luau scripts for known suspicious patterns.
 * This heuristic does not guarantee that a model or script is safe.
 */
export class AssetSecurityInspector {
  /**
   * Heuristically scans Luau source; a clean report is not a safety certification.
   */
  inspectScriptSource(scriptName: string, source: string): SecurityInspectionReport {
    const issues: SecurityIssue[] = [];

    for (const rule of SUSPICIOUS_PATTERNS) {
      const match = rule.pattern.exec(source);
      if (match) {
        issues.push({
          severity: rule.severity,
          type: rule.type,
          message: `${rule.message} (in ${scriptName})`,
          sourceSnippet: match[0].slice(0, 100),
        });
      }
    }

    const hasHighSeverity = issues.some((i) => i.severity === "high");

    return {
      safeToUse: !hasHighSeverity,
      scriptCount: 1,
      hasExecutableCode: source.trim().length > 0,
      issues,
      sanitized: false,
    };
  }

  /**
   * Generates Luau code to disable active scripts and remove scripts with suspicious names.
   * This does not inspect module source or certify the model as safe.
   */
  generateSanitizationScript(modelPath: string): string {
    const pathSegments = modelPath.split(".");
    if (pathSegments[0] === "game") pathSegments.shift();
    if (
      pathSegments.length === 0 ||
      pathSegments.some((segment) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(segment))
    ) {
      throw new TypeError("Model path must contain only dot-separated Luau instance names.");
    }

    return `
local model = game
for _, name in ipairs({${pathSegments.map((segment) => `"${segment}"`).join(", ")}}) do
  model = model:FindFirstChild(name)
  if not model then return "No target model" end
end
if not model:IsA("Instance") then return "No target model" end

local removedCount = 0
local disabledCount = 0

for _, descendant in ipairs(model:GetDescendants()) do
  if descendant:IsA("Script") or descendant:IsA("LocalScript") or descendant:IsA("ModuleScript") then
    -- Disable active execution
    if descendant:IsA("Script") or descendant:IsA("LocalScript") then
      pcall(function() descendant.Disabled = true end)
      disabledCount = disabledCount + 1
    end
    -- Check for malicious names or signs
    local name = string.lower(descendant.Name)
    if string.find(name, "virus") or string.find(name, "infect") or string.find(name, "backdoor") or string.find(name, "spread") then
      descendant:Destroy()
      removedCount = removedCount + 1
    end
  end
end

return string.format("%d active scripts disabled, %d suspiciously named scripts removed", disabledCount, removedCount)
`.trim();
  }
}
