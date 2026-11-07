import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  client: {
    workspaceFiles: {
      list: vi.fn(),
      read: vi.fn(),
      write: vi.fn(),
    },
    session: {
      changedFiles: vi.fn(),
    },
  },
}));

vi.mock("@/providers/ActiveSessionProvider", () => ({
  useActiveSession: () => ({ activeSessionId: "session-a" }),
}));
vi.mock("@/providers/OpenCodeClientProvider", () => ({
  useOpenCodeClient: () => ({ client: mocks.client }),
}));

import SessionFilesPanel from "@/components/SessionFilesPanel";

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionFilesPanel onClose={() => {}} />
    </QueryClientProvider>,
  );
}

describe("SessionFilesPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.client.workspaceFiles.list.mockImplementation(async (path?: string) => ({
      data:
        path === undefined
          ? [
              { path: "README.md", type: "file" },
              { path: "map.png", type: "file" },
              { path: "scripts", type: "directory" },
            ]
          : [{ path: "scripts/main.lua", type: "file" }],
    }));
    mocks.client.workspaceFiles.read.mockResolvedValue({
      data: new TextEncoder().encode("# Plan\n"),
    });
    mocks.client.workspaceFiles.write.mockResolvedValue({ data: {} });
    mocks.client.session.changedFiles.mockResolvedValue({ data: [] });
  });

  it("lists workspace files and previews raster images", async () => {
    mocks.client.workspaceFiles.read.mockImplementation(async ({ path }: { path: string }) => ({
      data: path.endsWith(".png")
        ? new Uint8Array([1, 2, 3])
        : new TextEncoder().encode("# Plan\n"),
    }));
    renderPanel();

    expect(await screen.findByText("scripts/main.lua")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "map.png" }));
    expect(await screen.findByAltText("map.png")).toHaveAttribute(
      "src",
      "data:image/png;base64,AQID",
    );
  });

  it("saves only supported text after confirmation and preserves non-editable files as read-only", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "README.md" }));

    const editor = await screen.findByRole("textbox", { name: "Edit README.md" });
    fireEvent.change(editor, { target: { value: "# Updated plan\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(mocks.client.workspaceFiles.write).toHaveBeenCalledOnce());
    expect(confirm).toHaveBeenCalledWith(
      "Save changes to README.md? This writes to the session workspace.",
    );
    expect(mocks.client.workspaceFiles.write).toHaveBeenCalledWith(
      { path: "README.md", content: new TextEncoder().encode("# Updated plan\n") },
      { throwOnError: true },
    );
    expect(await screen.findByText("Saved.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "scripts/main.lua" }));
    expect(await screen.findByRole("textbox", { name: "Edit scripts/main.lua" })).toHaveAttribute(
      "readonly",
    );
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    confirm.mockRestore();
  });

  it("refuses to overwrite a file that changed after it was loaded", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "README.md" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Edit README.md" }), {
      target: { value: "# Mine\n" },
    });
    mocks.client.workspaceFiles.read.mockResolvedValueOnce({
      data: new TextEncoder().encode("# Newer disk content\n"),
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("changed on disk");
    expect(mocks.client.workspaceFiles.write).not.toHaveBeenCalled();
  });

  it("filters by file type and expands or collapses the file list", async () => {
    mocks.client.workspaceFiles.list.mockResolvedValue({
      data: Array.from({ length: 35 }, (_, index) => ({
        path: `docs/plan-${index}.md`,
        type: "file" as const,
      })),
    });
    renderPanel();

    expect(await screen.findByText("docs/plan-0.md")).toBeInTheDocument();
    expect(screen.queryByText("docs/plan-34.md")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show more (5 remaining)" }));
    expect(await screen.findByText("docs/plan-34.md")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.queryByText("docs/plan-34.md")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Plans & docs" }));
    expect(screen.getByRole("button", { name: "Plans & docs" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText("docs/plan-0.md")).toBeInTheDocument();
  });

  it("highlights only paths recorded as changed in the active chat", async () => {
    mocks.client.session.changedFiles.mockResolvedValue({ data: ["README.md"] });
    renderPanel();

    expect(await screen.findByText("README.md")).toBeInTheDocument();
    expect(screen.getByText("this chat")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "This chat" }));
    expect(screen.getByRole("button", { name: /README\.md/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "map.png" })).not.toBeInTheDocument();
  });

  it("omits sensitive paths and refuses to display files containing likely secrets", async () => {
    mocks.client.workspaceFiles.list.mockImplementation(async (path?: string) => ({
      data:
        path === undefined
          ? [
              { path: "README.md", type: "file" },
              { path: ".env", type: "file" },
              { path: "secrets", type: "directory" },
              { path: "config.json", type: "file" },
            ]
          : [],
    }));
    mocks.client.workspaceFiles.read.mockResolvedValue({
      data: new TextEncoder().encode('{"api_key":"sk_live_123456789012345"}'),
    });
    renderPanel();

    expect(await screen.findByText("config.json")).toBeInTheDocument();
    expect(screen.queryByText(".env")).not.toBeInTheDocument();
    expect(screen.queryByText("secrets")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "config.json" }));
    expect(
      await screen.findByText(
        "This file wasn’t displayed because its contents may contain sensitive data.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Edit config.json" })).not.toBeInTheDocument();
  });
});
