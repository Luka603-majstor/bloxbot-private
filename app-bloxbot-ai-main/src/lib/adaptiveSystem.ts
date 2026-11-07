import type { AdaptiveProfile } from "../types/adaptive";

const GIB = 1024 ** 3;

export interface AdaptiveHardwareCapacity {
  cpuCores: number;
  totalMemoryBytes: number;
  availableMemoryBytes: number;
  maxGpuMemoryBytes: number;
}

export function selectAdaptiveProfile(hardware: AdaptiveHardwareCapacity): {
  profile: AdaptiveProfile;
  rationale: string;
} {
  if (
    hardware.totalMemoryBytes < 8 * GIB ||
    hardware.availableMemoryBytes < 4 * GIB ||
    hardware.cpuCores < 4
  ) {
    return {
      profile: "low-end",
      rationale:
        "Less than 8 GiB total RAM, less than 4 GiB currently available, or fewer than 4 CPU cores; prefer CPU-first, lightweight, and procedural workflows.",
    };
  }

  if (
    hardware.totalMemoryBytes >= 32 * GIB &&
    hardware.availableMemoryBytes >= 16 * GIB &&
    hardware.cpuCores >= 12 &&
    (hardware.maxGpuMemoryBytes >= 8 * GIB || hardware.cpuCores >= 16)
  ) {
    return {
      profile: "high-end",
      rationale:
        "At least 32 GiB total RAM, 16 GiB currently available, and 12 CPU cores, plus either an 8 GiB GPU or 16 CPU cores.",
    };
  }

  return {
    profile: "mid-range",
    rationale:
      "The available CPU, RAM, and GPU combination fits the balanced profile; no model is selected from VRAM alone.",
  };
}
