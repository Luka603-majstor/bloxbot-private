import { Schema } from "effect";
import { describe, expect, it, vi } from "vitest";

import { selectAdaptiveProfile } from "@/lib/adaptiveSystem";
import { AdaptiveSystemReportSchema } from "@/types/adaptive";
import { collectAdaptiveSystemReport } from "../../electron/adaptiveSystem";

const systeminformationMock = vi.hoisted(() => ({
  cpu: vi.fn(),
  mem: vi.fn(),
  osInfo: vi.fn(),
  graphics: vi.fn(),
  fsSize: vi.fn(),
  networkInterfaces: vi.fn(),
}));

vi.mock("systeminformation", () => systeminformationMock);

const GIB = 1024 ** 3;

describe("selectAdaptiveProfile", () => {
  it("selects low-end for limited RAM or CPU cores", () => {
    expect(
      selectAdaptiveProfile({
        cpuCores: 8,
        totalMemoryBytes: 7 * GIB,
        availableMemoryBytes: 6 * GIB,
        maxGpuMemoryBytes: 24 * GIB,
      }).profile,
    ).toBe("low-end");
    expect(
      selectAdaptiveProfile({
        cpuCores: 2,
        totalMemoryBytes: 64 * GIB,
        availableMemoryBytes: 32 * GIB,
        maxGpuMemoryBytes: 24 * GIB,
      }).profile,
    ).toBe("low-end");
  });

  it("does not select high-end from VRAM alone", () => {
    expect(
      selectAdaptiveProfile({
        cpuCores: 8,
        totalMemoryBytes: 16 * GIB,
        availableMemoryBytes: 12 * GIB,
        maxGpuMemoryBytes: 24 * GIB,
      }).profile,
    ).toBe("mid-range");
  });

  it("selects high-end only when memory, CPU, and GPU or extra CPU capacity agree", () => {
    expect(
      selectAdaptiveProfile({
        cpuCores: 12,
        totalMemoryBytes: 32 * GIB,
        availableMemoryBytes: 16 * GIB,
        maxGpuMemoryBytes: 8 * GIB,
      }).profile,
    ).toBe("high-end");
    expect(
      selectAdaptiveProfile({
        cpuCores: 16,
        totalMemoryBytes: 32 * GIB,
        availableMemoryBytes: 16 * GIB,
        maxGpuMemoryBytes: 0,
      }).profile,
    ).toBe("high-end");
  });

  it("uses available RAM to downgrade a memory-pressured high-end machine", () => {
    expect(
      selectAdaptiveProfile({
        cpuCores: 16,
        totalMemoryBytes: 64 * GIB,
        availableMemoryBytes: 6 * GIB,
        maxGpuMemoryBytes: 24 * GIB,
      }).profile,
    ).toBe("mid-range");
  });

  it("collects a schema-valid report and probes only fixed loopback health endpoints", async () => {
    systeminformationMock.cpu.mockResolvedValue({
      brand: "Test CPU",
      manufacturer: "Test",
      cores: 16,
      speed: 3.4,
    });
    systeminformationMock.mem.mockResolvedValue({
      total: 64 * GIB,
      available: 32 * GIB,
    });
    systeminformationMock.osInfo.mockResolvedValue({
      distro: "Test OS",
      release: "1",
      arch: "x64",
    });
    systeminformationMock.graphics.mockResolvedValue({
      controllers: [
        {
          vendor: "AMD",
          model: "Test GPU",
          vram: 16 * 1024,
          driverVersion: "1",
        },
      ],
    });
    systeminformationMock.fsSize.mockResolvedValue([
      { mount: "C:", size: 100 * GIB, available: 50 * GIB },
    ]);
    systeminformationMock.networkInterfaces.mockResolvedValue([
      { internal: false, operstate: "up" },
    ]);
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const report = await collectAdaptiveSystemReport();
      expect(Schema.decodeUnknownSync(AdaptiveSystemReportSchema)(report)).toEqual(report);
      expect(report.profile).toBe("high-end");
      expect(report.networkConnected).toBe(true);
      expect(report.runtimes.map((item) => item.id)).toContain("triposr");
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(
        expect.arrayContaining([
          "http://127.0.0.1:11434/api/version",
          "http://127.0.0.1:8188/system_stats",
        ]),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
