import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { scrubEvent } from "./sentry-shared";

// QA fix/frames-url ciclo 2: a exceção de 13 dígitos (hash/epoch) não pode abrir telefone com DDI nem cartão.
const frameOf = (frame: Record<string, string>) => {
  const out = scrubEvent({
    exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [frame] } }] },
  } as unknown as Event) as unknown as { exception: { values: { stacktrace: { frames: Record<string, string>[] } }[] } };
  return JSON.stringify(out.exception.values[0]!.stacktrace.frames[0]);
};

describe("13 dígitos no frame não é salvo-conduto para PII (QA ciclo 2)", () => {
  it("telefone com DDI 55 (13 dígitos) não sai", () => {
    expect(frameOf({ filename: "https://x.test/tel/5511999998888/a.js" })).not.toContain("5511999998888");
  });

  it("telefone com DDI e + (13 dígitos) não sai", () => {
    expect(frameOf({ filename: "https://x.test/tel/+5511999998888/a.js" })).not.toContain("5511999998888");
  });

  it("cartão de 13 dígitos não sai", () => {
    expect(frameOf({ filename: "https://x.test/pay/4111111111111/a.js" })).not.toContain("4111111111111");
  });

  it("guarda: hash de 13 dígitos num chunk continua inteiro (intenção do Dev)", () => {
    expect(frameOf({ filename: "https://x.test/_next/static/chunks/a-1234567890123.js" })).toContain("a-1234567890123.js");
  });
});
