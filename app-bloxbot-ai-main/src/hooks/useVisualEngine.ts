import { useQuery } from "@tanstack/react-query";

import { desktop } from "@/lib/desktop";
import { qk } from "@/lib/queryKeys";
import type { VisualEngineReport } from "@/types/visualEngine";

/**
 * The Visual Intelligence capability report. Discovery runs in the main
 * process against the live Studio MCP server, so this only polls — it never
 * blocks the interface on a slow Studio.
 */
export function useVisualEngine() {
  return useQuery<VisualEngineReport>({
    queryKey: qk.visualEngine,
    queryFn: () => desktop.getVisualEngineReport(),
    refetchInterval: 15_000,
    retry: 1,
  });
}
