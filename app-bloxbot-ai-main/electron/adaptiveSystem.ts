import { constants } from "node:fs";
import { access, readdir } from "node:fs/promises";
import { delimiter, join } from "node:path";

import * as systeminformation from "systeminformation";

import { selectAdaptiveProfile } from "../src/lib/adaptiveSystem";
import type { AdaptiveSystemReport } from "../src/types/adaptive";

type OptionalResult<T> = { value: T; warning: null } | { value: null; warning: string };

async function readOptional<T>(label: string, operation: () => Promise<T>): Promise<OptionalResult<T>> {
  try {
    return { value: await operation(), warning: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    return { value: null, warning: `${label} could not be read: ${reason}` };
  }
}

async function executableExists(path: string): Promise<boolean> {
  try {
    await access(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findOnPath(command: string): Promise<string | null> {
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").map((extension) => extension.toLowerCase())
      : [""];
  for (const directory of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(directory, `${command}${extension}`);
      if (await executableExists(candidate)) return candidate;
    }
  }
  return null;
}

async function findBlender(): Promise<string | null> {
  const inPath = await findOnPath("blender");
  if (inPath) return inPath;
  if (process.platform !== "win32") return null;

  const installRoots = [
    process.env.ProgramFiles && join(process.env.ProgramFiles, "Blender Foundation"),
    process.env["ProgramFiles(x86)"] && join(process.env["ProgramFiles(x86)"], "Blender Foundation"),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs", "Blender Foundation"),
  ].filter((path): path is string => Boolean(path));
  for (const root of installRoots) {
    try {
      const versions = await readdir(root);
      for (const version of versions) {
        const candidate = join(root, version, "blender.exe");
        if (await executableExists(candidate)) return candidate;
      }
    } catch {
      // Missing standard installation folders are expected.
    }
  }
  return null;
}

async function probeLocalEndpoint(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(900),
    });
    return response.ok ? null : `Local endpoint returned HTTP ${response.status}.`;
  } catch {
    return "No local service answered the health check.";
  }
}

function runtime(
  id: string,
  name: string,
  state: "available" | "not-detected" | "not-integrated",
  detail: string,
) {
  return { id, name, state, detail };
}

async function inspectRuntimes(): Promise<AdaptiveSystemReport["runtimes"]> {
  const [ollamaFailure, comfyFailure, blender, audacity, materialMaker] = await Promise.all([
    probeLocalEndpoint("http://127.0.0.1:11434/api/version"),
    probeLocalEndpoint("http://127.0.0.1:8188/system_stats"),
    findBlender(),
    findOnPath("audacity"),
    findOnPath("material-maker"),
  ]);
  return [
    runtime(
      "ollama",
      "Ollama",
      ollamaFailure ? "not-detected" : "available",
      ollamaFailure ?? "Responded on loopback; no model was selected or invoked.",
    ),
    runtime(
      "comfyui",
      "ComfyUI",
      comfyFailure ? "not-detected" : "available",
      comfyFailure ?? "Responded on loopback; no workflow was submitted.",
    ),
    runtime(
      "blender",
      "Blender",
      blender ? "available" : "not-detected",
      blender ? "Executable found; BloxBot did not launch it." : "Executable not found on PATH or standard Windows install folders.",
    ),
    runtime(
      "audacity",
      "Audacity",
      audacity ? "available" : "not-detected",
      audacity ? "Command found on PATH; BloxBot did not launch it." : "Command not found on PATH.",
    ),
    runtime(
      "material-maker",
      "Material Maker",
      materialMaker ? "available" : "not-detected",
      materialMaker ? "Command found on PATH; BloxBot did not launch it." : "Command not found on PATH.",
    ),
    runtime(
      "triposr",
      "TripoSR",
      "not-integrated",
      "Image-to-3D generation is not integrated in this build.",
    ),
  ];
}

export async function collectAdaptiveSystemReport(): Promise<AdaptiveSystemReport> {
  const [cpu, memory, os, graphicsResult, diskResult, networkResult] = await Promise.all([
    systeminformation.cpu(),
    systeminformation.mem(),
    systeminformation.osInfo(),
    readOptional("GPU information", () => systeminformation.graphics()),
    readOptional("Disk information", () => systeminformation.fsSize()),
    readOptional("Network interface information", () => systeminformation.networkInterfaces()),
  ]);

  const graphics = graphicsResult.value?.controllers ?? [];
  const maxGpuMemoryBytes = graphics.reduce(
    (maximum, controller) =>
      Math.max(maximum, controller.vram === null ? 0 : controller.vram * 1024 ** 2),
    0,
  );
  const { profile, rationale } = selectAdaptiveProfile({
    cpuCores: cpu.cores,
    totalMemoryBytes: memory.total,
    availableMemoryBytes: memory.available,
    maxGpuMemoryBytes,
  });
  const warnings = [
    graphicsResult.warning,
    diskResult.warning,
    networkResult.warning,
  ].filter((warning): warning is string => warning !== null);
  const runtimes = await inspectRuntimes();

  return {
    capturedAt: new Date().toISOString(),
    profile,
    profileRationale: rationale,
    cpu: {
      model: cpu.brand || cpu.manufacturer || "Unknown processor",
      cores: cpu.cores,
      speedGhz: cpu.speed,
    },
    memory: {
      totalBytes: memory.total,
      availableBytes: memory.available,
    },
    gpus: graphics.map((controller) => ({
      vendor: controller.vendor || "Unknown vendor",
      model: controller.model || controller.name || "Unknown GPU",
      vramBytes: controller.vram === null ? null : controller.vram * 1024 ** 2,
      driverVersion: controller.driverVersion || null,
    })),
    disks: (diskResult.value ?? []).map((disk) => ({
      mount: disk.mount,
      totalBytes: disk.size,
      availableBytes: disk.available,
    })),
    os: `${os.distro} ${os.release} (${os.arch})`,
    networkConnected: (networkResult.value ?? []).some(
      (network) => !network.internal && network.operstate === "up",
    ),
    runtimes,
    warnings,
  };
}
