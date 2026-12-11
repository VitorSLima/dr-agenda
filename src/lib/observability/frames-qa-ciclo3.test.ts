import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { scrubEvent } from "./sentry-shared";

// QA fix/frames-url ciclo 3: 13 dígitos só ficam se começarem com 1 (epoch); nome@versão só em contexto de pacote.
const frameOut = (filename: string) => {
  const out = scrubEvent({
    exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [{ filename }] } }] },
  } as unknown as Event) as unknown as { exception: { values: { stacktrace: { frames: { filename: string }[] } }[] } };
  return out.exception.values[0]!.stacktrace.frames[0]!.filename;
};

describe("frames: PII por segmento sem salvo-conduto (QA ciclo 3)", () => {
  it.each([
    ["telefone com DDI 55 (13 dígitos)", "https://x.test/tel/5511999998888/a.js", "5511999998888"],
    ["telefone com DDI e +", "https://x.test/tel/+5511999998888/a.js", "5511999998888"],
    ["telefone 11 dígitos", "https://x.test/tel/11999998888/a.js", "11999998888"],
    ["cartão 13 dígitos (4…)", "https://x.test/pay/4111111111111/a.js", "4111111111111"],
    ["cartão 13 dígitos (5…)", "https://x.test/pay/5555555555554/a.js", "5555555555554"],
    ["cartão 16 dígitos", "https://x.test/pay/4111111111111111/a.js", "4111111111111111"],
    ["nome@versão fora de pacote", "https://x.test/u/maria.silva@1.2.3/a.js", "maria.silva"],
    ["e-mail em segmento", "https://x.test/users/joao@exemplo.com/page.js", "joao@exemplo.com"],
    ["e-mail codificado", "https://x.test/users/joao%40exemplo.com/page.js", "joao%40exemplo.com"],
    ["e-mail+versão em .pnpm", "file:///app/node_modules/.pnpm/joao@exemplo.com+x@1.0.0/a.js", "joao@exemplo.com"],
    ["e-mail após ;", "https://x.test/a.js;email=joao@exemplo.com", "joao@exemplo.com"],
    ["senha em segmento", "https://x.test/app/senha=SEGREDO/a.js", "SEGREDO"],
    ["userinfo", "https://joao:senha123@x.test/a.js", "senha123"],
  ])("redige: %s", (_label, input, pii) => {
    expect(frameOut(input)).not.toContain(pii);
  });

  it.each([
    ["hash de chunk 13 dígitos começando com 1", "https://x.test/_next/static/chunks/a-1234567890123.js", "a-1234567890123.js"],
    ["@escopo em .pnpm", "node_modules/.pnpm/@better-auth+core@1.7.30/dist/x.js", "@better-auth+core@1.7.30"],
    ["@escopo em node_modules", "node_modules/@better-auth/core/dist/x.js", "@better-auth/core/dist/x.js"],
    ["@sentry", "node_modules/@sentry/nextjs/build/x.js", "@sentry/nextjs/build/x.js"],
  ])("mantém: %s", (_label, input, kept) => {
    expect(frameOut(input)).toContain(kept);
  });
});
