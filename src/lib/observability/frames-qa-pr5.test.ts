import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { scrubEvent } from "./sentry-shared";

// QA PR #5 (fix/frames-url @06ff33c): forma NFKC e sem \p{Cf} também neutraliza PII no caminho do frame.
const frameOut = (filename: string) => {
  const out = scrubEvent({
    exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [{ filename }] } }] },
  } as unknown as Event) as unknown as { exception: { values: { stacktrace: { frames: { filename: string }[] } }[] } };
  return out.exception.values[0]!.stacktrace.frames[0]!.filename;
};

describe("frames: forma dobrada (QA PR #5)", () => {
  it.each([
    ["@ fullwidth (＠) em e-mail", "https://x.test/joao＠x.com/a.js", "x.com"],
    ["zero-width no e-mail", "https://x.test/joao​@exemplo.com/a.js", "exemplo.com"],
    ["ZWJ no e-mail", "https://x.test/joao‍@exemplo.com/a.js", "exemplo.com"],
    ["dígitos fullwidth com DDI", "https://x.test/tel/５５１１９９９９９８８８８/a.js", "９９９"],
  ])("redige: %s", (_label, input, pii) => {
    expect(frameOut(input)).not.toContain(pii);
  });

  it("mantém hash/epoch começando com 1 (guarda)", () => {
    expect(frameOut("https://x.test/_next/static/chunks/a-1234567890123.js")).toContain("a-1234567890123.js");
  });
});
