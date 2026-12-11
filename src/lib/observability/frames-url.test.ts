import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { scrubUrl } from "./redact";
import { scrubEvent } from "./sentry-shared";

type Frame = { filename?: string; abs_path?: string; function?: string };
const framesOf = (frames: unknown[]) => {
  const out = scrubEvent({ exception: { values: [{ type: "Error", value: "x", stacktrace: { frames } }] } } as unknown as Event) as unknown as {
    exception: { values: { stacktrace: { frames: Frame[] } }[] };
  };
  return out.exception.values[0]!.stacktrace.frames;
};

describe("frames: só query e fragmento saem; o caminho fica", () => {
  it("1. caminho com @scope (node_modules e chunk do Next) sobrevive", () => {
    const [a, b, c] = framesOf([
      { filename: "/app/node_modules/@better-auth/core/dist/x.js?v=1", abs_path: "file:///app/node_modules/@better-auth/core/dist/x.js?v=1" },
      { filename: "https://app.exemplo.com/_next/static/chunks/node_modules_@better-auth_core_abc123.js" },
      { filename: "webpack-internal:///(rsc)/node_modules/@sentry/nextjs/build/esm/x.js", abs_path: "node_modules/.pnpm/@better-auth+core@1.7.30/x.js" },
    ]);
    expect(a).toEqual({
      filename: "/app/node_modules/@better-auth/core/dist/x.js",
      abs_path: "file:///app/node_modules/@better-auth/core/dist/x.js",
    });
    expect(b!.filename).toBe("https://app.exemplo.com/_next/static/chunks/node_modules_@better-auth_core_abc123.js");
    expect(c!.filename).toBe("webpack-internal:///(rsc)/node_modules/@sentry/nextjs/build/esm/x.js");
    expect(c!.abs_path).toBe("node_modules/.pnpm/@better-auth+core@1.7.30/x.js");
  });

  it("2. PII na query ou no fragmento some (e-mail, token, CPF)", () => {
    const frames = framesOf([
      { filename: "https://a.com/_next/x.js?email=joao@exemplo.com&token=abc123", abs_path: "https://a.com/_next/x.js#cpf=123.456.789-09" },
      { filename: "/x.js?a=1#b=2" },
      { filename: "/x.js#frag?q=1" },
    ]);
    expect(JSON.stringify(frames)).not.toMatch(/joao|abc123|123\.456|exemplo\.com&/);
    expect(frames[0]).toEqual({ filename: "https://a.com/_next/x.js", abs_path: "https://a.com/_next/x.js" });
    expect(frames[1]!.filename).toBe("/x.js");
    expect(frames[2]!.filename).toBe("/x.js");
  });

  it("nome@versão e @escopo não são e-mail; e-mail de verdade no mesmo caminho continua :redacted", () => {
    const frames = framesOf([
      { filename: "/app/node_modules/core@1.7.30/dist/x.js" },
      { filename: "/app/node_modules/pkg@2.0.0-beta.1/x.js" },
      { filename: "/app/node_modules/.pnpm/@better-auth+core@1.7.30/node_modules/@better-auth/core/x.js" },
      { filename: "/app/node_modules_@better-auth_core_abc123.js" },
      { filename: "/app/joao@exemplo.com@1.0.0/x.js" },
      { filename: "/app/node_modules/core@1.7.30/joao@exemplo.com/x.js" },
      { filename: "/app/joao@exemplo.com/x.js" },
    ]);
    expect(frames.map((f) => f.filename)).toEqual([
      "/app/node_modules/core@1.7.30/dist/x.js",
      "/app/node_modules/pkg@2.0.0-beta.1/x.js",
      "/app/node_modules/.pnpm/@better-auth+core@1.7.30/node_modules/@better-auth/core/x.js",
      "/app/node_modules_@better-auth_core_abc123.js",
      "/app/:redacted/x.js",
      "/app/node_modules/core@1.7.30/:redacted/x.js",
      "/app/:redacted/x.js",
    ]);
  });

  it("hash com exatamente 13 dígitos fica inteiro; 14+ (cartão, CNPJ), CPF e telefone continuam :redacted", () => {
    const frames = framesOf([
      { filename: "/_next/static/chunks/a-1234567890123.js" },
      { filename: "/_next/static/chunks/app-12345678901234567.js" },
      { filename: "/app/4111111111111111/x.js" },
      { filename: "/app/inline-4111111111111111.js" },
      { filename: "/app/12345678000195/x.js" },
      { filename: "/_next/static/chunks/chunk-1700000000000.js?v=1#x" },
      { filename: "/app/12345678909/x.js" },
      { filename: "/app/123.456.789-09/x.js" },
      { filename: "/app/11999998888/x.js" },
      { filename: "/app/(11) 99999-8888/x.js" },
    ]);
    expect(frames.map((f) => f.filename)).toEqual([
      "/_next/static/chunks/a-1234567890123.js",
      "/_next/static/chunks/:redacted",
      "/app/:redacted/x.js",
      "/app/:redacted",
      "/app/:redacted/x.js",
      "/_next/static/chunks/chunk-1700000000000.js",
      "/app/:redacted/x.js",
      "/app/:redacted/x.js",
      "/app/:redacted/x.js",
      "/app/:redacted/x.js",
    ]);
  });

  it("13 dígitos só ficam se forem epoch (começam com 1); telefone com DDI e cartão de 13 somem", () => {
    const frames = framesOf([
      { filename: "/_next/static/chunks/a-1700000000000.js" },
      { filename: "/tel/5511999998888/a.js" },
      { filename: "/tel/+5511999998888/a.js" },
      { filename: "/pay/4111111111111/a.js" },
      { filename: "/pay/a-4111111111111.js" },
    ]);
    expect(frames.map((f) => f.filename)).toEqual([
      "/_next/static/chunks/a-1700000000000.js",
      "/tel/:redacted/a.js",
      "/tel/:redacted/a.js",
      "/pay/:redacted/a.js",
      "/pay/:redacted",
    ]);
  });

  it("@versão só é pacote depois de node_modules/ ou .pnpm/ (ou em node_modules_); fora disso é regra normal", () => {
    const frames = framesOf([
      { filename: "/app/maria.silva@1.2.3/x.js" },
      { filename: "/app/joao@1.2.3/x.js" },
      { filename: "/app/node_modules/maria.silva@1.2.3/x.js" },
      { filename: "/app/node_modules/.pnpm/pkg@1.2.3/x.js" },
      { filename: "/app/.pnpm/@better-auth+core@1.7.30/x.js" },
      { filename: "/app/_next/node_modules_core@1.7.30_abc.js" },
      { filename: "/app/node_modules/core@1.7.30/dist/maria.silva@1.2.3/x.js" },
    ]);
    expect(frames.map((f) => f.filename)).toEqual([
      "/app/:redacted/x.js",
      "/app/:redacted/x.js",
      "/app/node_modules/maria.silva@1.2.3/x.js",
      "/app/node_modules/.pnpm/pkg@1.2.3/x.js",
      "/app/.pnpm/@better-auth+core@1.7.30/x.js",
      "/app/_next/node_modules_core@1.7.30_abc.js",
      "/app/node_modules/core@1.7.30/dist/:redacted/x.js",
    ]);
  });

  it("e-mail disfarçado (＠ largo, caractere invisível) no caminho do frame sai; pacote e epoch seguem", () => {
    const frames = framesOf([
      { filename: "/joao＠x.com/a.js" },
      { filename: "/jo\u200bao@x.com/a.js" },
      { filename: "/app/node_modules/core@1.7.30/dist/x.js" },
      { filename: "/app/node_modules/@sentry/nextjs/x.js" },
      { filename: "/_next/static/chunks/a-1700000000000.js" },
    ]);
    expect(frames.map((f) => f.filename)).toEqual([
      "/:redacted/a.js",
      "/:redacted/a.js",
      "/app/node_modules/core@1.7.30/dist/x.js",
      "/app/node_modules/@sentry/nextjs/x.js",
      "/_next/static/chunks/a-1700000000000.js",
    ]);
  });

  it("pacote com @ codificado (%40) em node_modules segue inteiro; e-mail %40 fora de pacote sai", () => {
    const frames = framesOf([
      { filename: "/app/node_modules/core%401.7.30/dist/x.js" },
      { filename: "/app/node_modules/core%2540" + "1.7.30/dist/x.js" },
      { filename: "/app/joao%40x.com/a.js" },
      { filename: "/app/joao%2540x%2Ecom/a.js" },
    ]);
    expect(frames.map((f) => f.filename)).toEqual([
      "/app/node_modules/core%401.7.30/dist/x.js",
      "/app/node_modules/core%2540" + "1.7.30/dist/x.js",
      "/app/:redacted/a.js",
      "/app/:redacted/a.js",
    ]);
  });

  it("scrubUrl sem a opção continua igual: nome@versão em caminho de URL é tratado como e-mail", () => {
    expect(scrubUrl("/p/core@1.7.30/x")).toBe("/p/:redacted/x");
    expect(scrubUrl("/p/node_modules/core@1.7.30/x", { packages: true })).toBe("/p/node_modules/core@1.7.30/x");
  });

  it("filename sem query/fragmento passa igual; valor vazio ou não string é ignorado", () => {
    const [f] = framesOf([{ filename: "app/page.tsx", abs_path: "", function: "f" }, { filename: 5 }]);
    expect(f).toEqual({ filename: "app/page.tsx", abs_path: "", function: "f" });
  });
});
