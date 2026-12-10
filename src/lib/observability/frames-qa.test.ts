import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { scrubEvent } from "./sentry-shared";

// QA fix/frames-url: a troca de scrubUrl por stripQueryAndFragment tirou a limpeza de PII do caminho do frame.
const pathOf = (frame: Record<string, string>) => {
  const out = scrubEvent({
    exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [frame] } }] },
  } as unknown as Event) as unknown as { exception: { values: { stacktrace: { frames: Record<string, string>[] } }[] } };
  const f = out.exception.values[0]!.stacktrace.frames[0]!;
  return JSON.stringify(f);
};

describe("PII no caminho do frame (QA, regressão contra a main)", () => {
  it("e-mail no segmento do caminho (filename) não sai", () => {
    expect(pathOf({ filename: "https://x.test/users/joao@exemplo.com/page.js" })).not.toContain("joao@exemplo.com");
  });

  it("e-mail no segmento do caminho (abs_path) não sai", () => {
    expect(pathOf({ abs_path: "/app/users/joao@exemplo.com/page.js" })).not.toContain("joao@exemplo.com");
  });

  it("CPF no caminho não sai", () => {
    expect(pathOf({ filename: "https://x.test/cpf/123.456.789-09/a.js" })).not.toContain("123.456.789-09");
  });

  it("telefone no caminho não sai", () => {
    expect(pathOf({ filename: "https://x.test/tel/11999998888/a.js" })).not.toContain("11999998888");
  });

  it("token= e senha= no caminho não saem", () => {
    expect(pathOf({ filename: "https://x.test/api/token=SEGTOKEN/a.js" })).not.toContain("SEGTOKEN");
    expect(pathOf({ abs_path: "/app/senha=SEGREDO/a.js" })).not.toContain("SEGREDO");
  });

  it("senha no userinfo da URL do filename não sai", () => {
    expect(pathOf({ filename: "https://joao:senha123@x.test/a.js" })).not.toContain("senha123");
  });

  it("e-mail em blob: e em data: não sai", () => {
    expect(pathOf({ filename: "blob:https://x.test/joao@exemplo.com" })).not.toContain("joao@exemplo.com");
    expect(pathOf({ filename: "data:text/javascript,var%20e%3D%22joao%40exemplo.com%22" })).not.toContain("joao");
  });

  it("e-mail no host de extensão de navegador não sai", () => {
    expect(pathOf({ filename: "moz-extension://joao@x.test/a.js" })).not.toContain("joao@");
  });
});

describe("guarda: caminhos com @scope continuam inteiros (aceite 1)", () => {
  it("node_modules/@better-auth com ?v=1 fica sem a query", () => {
    expect(pathOf({ filename: "/app/node_modules/@better-auth/core/dist/x.js?v=1" })).toBe(
      JSON.stringify({ filename: "/app/node_modules/@better-auth/core/dist/x.js" }),
    );
  });
});
