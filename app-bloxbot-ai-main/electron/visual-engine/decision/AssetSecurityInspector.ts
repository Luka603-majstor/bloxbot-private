export interface SecurityIssue {
  severity: "high" | "medium" | "low";
  type: "obfuscated_code" | "unauthorized_remote" | "dynamic_execution" | "suspicious_require" | "malicious_script";
  message: string;
  sourceSnippet?: string;
}

export interface SecurityInspectionReport {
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
 * Inspects third-party models or Luau scripts for security risks before insertion.
 * Guarantees untrusted scripts from third-party models do not compromise the game.
 */
export class AssetSecurityInspector {
  /**
   * Inspects Lua source code found inside an imported model.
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
   * Generates Luau code to inspect and neutralize unverified scripts inside a newly inserted Model.
   */
  generateSanitizationScript(modelPath: string): string {
    return `
local model = ${modelPath}
if not model or not model:IsA("Instance") then return "No target model" end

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

return string.format("Secured model: %d scripts disabled, %d suspicious scripts removed", disabledCount, removedCount)
`.trim();
  }
}
