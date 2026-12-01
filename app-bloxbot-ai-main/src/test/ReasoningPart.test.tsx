import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReasoningPartView } from "@/components/ChatMessages";
import type { Part } from "@/lib/opencode/types";

describe("ReasoningPartView", () => {
  it("collapses thought content when the thought text itself is clicked", () => {
    const part: Extract<Part, { type: "reasoning" }> = {
      id: "thought-1",
      sessionID: "session-1",
      messageID: "message-1",
      type: "reasoning",
      text: "Inspecting the current project structure.",
      time: { start: 1, end: 2 },
    };
    render(<ReasoningPartView part={part} />);

    fireEvent.click(screen.getByRole("button", { name: "Thought" }));
    expect(screen.getByText(part.text)).toBeInTheDocument();

    fireEvent.click(screen.getByText(part.text));
    expect(screen.queryByText(part.text)).not.toBeInTheDocument();
  });
});
