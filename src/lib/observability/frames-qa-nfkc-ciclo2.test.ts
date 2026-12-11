import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { scrubString } from "./redact";
import { scrubEvent } from "./sentry-shared";

// QA fix/nfkc-texto ciclo 2: @ e ponto codificados (até 3 níveis de %25), sem diferenciar maiúscula.
const frameOut = (filename: string) => {
  const out = scrubEvent({
    exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [{ filename }] } }] },
  } as unknown as Event) as unknown as { exception: { values: { stacktrace: { frames: { filename: string }[] } }[] } };
  return out.exception.values[0]!.stacktrace.frames[0]!.filename;
};

describe("texto: e-mail codificado até 3 níveis (QA ciclo 2)", () => {
  it.each([
    ["@ codificado 0 níveis", "c joao%40exemplo.com fim"],
    ["@ codificado 1 nível", "c joao%2540exemplo.com fim"],
    ["@ codificado 2 níveis", "c joao%252540exemplo.com fim"],
    ["@ codificado 3 níveis", "c joao%25252540exemplo.com fim"],
    ["ponto %2E", "c joao%40exemplo%2Ecom fim"],
    ["ponto %252E", "c joao%40exemplo%252Ecom fim"],
    ["maiúscula no sufixo", "c joao%40exemplo%2EcOm fim"],
    ["tudo maiúsculo", "c JOAO%40EXEMPLO%2ECOM fim"],
  ])("redige: %s", (_label, input) => {
    expect(scrubString(input)).not.toContain("exemplo");
  });
});

describe("frames: e-mail codificado e nome@versão em node_modules (QA ciclo 2)", () => {
  it("redige e-mail codificado no segmento", () => {
    expect(frameOut("node_modules/joao%2540exemplo.com/x.js")).not.toContain("exemplo");
  });

  it("mantém core%401.7.30 e @better-auth+core%401.7.30 (pacote)", () => {
    expect(frameOut("node_modules/core%401.7.30/dist/x.js")).toContain("core%401.7.30");
    expect(frameOut("node_modules/.pnpm/@better-auth+core%401.7.30/dist/x.js")).toContain("@better-auth+core%401.7.30");
  });
});
