import { describe, expect, it } from "vitest";
import { retryStatusPresentation } from "@/lib/opencode/retryStatus";

describe("retry status guidance", () => {
  it("explains TLS handshake retries without suggesting insecure fallbacks", () => {
    expect(
      retryStatusPresentation(
        "EPROTO: The TLS handshake failed. Does the server speak TLS on this port?",
      ),
    ).toMatchObject({
      label: "Provider connection failed",
      detail: expect.stringContaining("won’t disable TLS verification"),
    });
  });

  it("keeps ordinary server retry messages intact", () => {
    expect(retryStatusPresentation("Rate limit exceeded")).toEqual({
      label: "Waiting to retry",
      detail: "Rate limit exceeded",
    });
  });
});
