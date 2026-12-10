import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { scrubString, scrubUrl, scrubValues } from "./redact";
import { scrubEvent } from "./sentry-shared";

type Out = {
  user: { id: string };
  exception: { values: { stacktrace?: { frames: Record<string, unknown>[] } }[] };
};
const scrub = (event: object) => scrubEvent(event as Event) as unknown as Out;

// Correções que o Portfolio achou no molde (Segurança, PR #2 do my-portfolio).
describe("5a. user.id passa por scrubString", () => {
  it("id com PII não sai; id técnico passa igual; email e username continuam fora", () => {
    const out = scrub({ user: { id: "joao@exemplo.com", email: "x@y.com", username: "joao" } });
    const json = JSON.stringify(out);
    expect(json).not.toContain("joao");
    expect(json).not.toContain("x@y.com");
    expect(scrub({ user: { id: "42" } }).user).toEqual({ id: "42" });
    expect(scrub({ user: { id: 7 } }).user).toEqual({ id: "7" });
  });

  it("id com CPF também é limpo", () => {
    expect(scrub({ user: { id: "123.456.789-09" } }).user.id).toBe("[redacted]");
  });
});

describe("5b. frames da stack por allowlist", () => {
  const frame = {
    filename: "https://site.com/_next/static/chunks/a.js?email=joao@exemplo.com",
    abs_path: "https://site.com/_next/static/chunks/a.js#email=joao@exemplo.com", // caminho fica; query e fragmento saem (frames-url.test.ts)
    function: "tratar",
    module: "app/tratar",
    lineno: 10,
    colno: 5,
    in_app: true,
    context_line: "const email = 'joao@exemplo.com'",
    pre_context: ["cpf = 123.456.789-09"],
    post_context: ["token = Bearer abc.def"],
    vars: { cpf: "123.456.789-09", nome: "Maria Silva" },
    campoNovoDoSdk: "Maria Silva",
  };

  it("vars, context_line, pre/post_context e campos extras saem; o resto sobrevive limpo", () => {
    const out = scrub({ exception: { values: [{ type: "Error", value: "falha", stacktrace: { frames: [frame, "lixo", null] } }] } });
    const frames = out.exception.values[0]!.stacktrace!.frames;
    const json = JSON.stringify(out);
    for (const secret of ["joao@exemplo.com", "123.456.789-09", "Maria Silva", "Bearer abc", "context_line", "vars", "campoNovoDoSdk"]) {
      expect(json).not.toContain(secret);
    }
    expect(frames).toHaveLength(1);
    expect(Object.keys(frames[0]!).sort()).toEqual(["abs_path", "colno", "filename", "function", "in_app", "lineno", "module"]);
    expect(frames[0]).toMatchObject({ function: "tratar", module: "app/tratar", lineno: 10, colno: 5, in_app: true });
    expect(frames[0]!.filename).toBe("https://site.com/_next/static/chunks/a.js");
  });

  it("stacktrace sem frames válidos é removido; sem stacktrace, nada é inventado", () => {
    const a = scrub({ exception: { values: [{ type: "Error", value: "x", stacktrace: { vars: { a: "Maria" } } }] } });
    expect(a.exception.values[0]).not.toHaveProperty("stacktrace");
    const b = scrub({ exception: { values: [{ type: "Error", value: "x" }] } });
    expect(b.exception.values[0]).not.toHaveProperty("stacktrace");
  });
});

describe("5c. profundidade máxima devolve [redacted]", () => {
  it("scrubValues (contextos seguros) não devolve a subárvore original", () => {
    let deep: Record<string, unknown> = { email: "fundo@exemplo.com", cpf: "123.456.789-09" };
    for (let i = 0; i < 12; i++) deep = { n: deep };
    const out = JSON.stringify(scrubValues(deep));
    expect(out).not.toContain("fundo@exemplo.com");
    expect(out).not.toContain("123.456.789-09");
    expect(out).toContain("[redacted]");
  });

  it("pelo evento: contexto 'os' profundo", () => {
    let deep: Record<string, unknown> = { email: "joao@exemplo.com" };
    for (let i = 0; i < 12; i++) deep = { n: deep };
    expect(JSON.stringify(scrub({ contexts: { os: { name: "iOS", deep } } }))).not.toContain("joao@exemplo.com");
  });
});

describe("5d. e-mail em forma decomposta (NFD)", () => {
  const nfd = (s: string) => s.normalize("NFD");

  it("joão@x.com decomposto é redigido inteiro", () => {
    const email = nfd("joão@exemplo.com");
    expect(email).not.toBe("joão@exemplo.com");
    const out = scrubString(`falha para ${email} fim`);
    expect(out).toBe("falha para [redacted] fim");
  });

  it("local e domínio com marcas combinantes", () => {
    for (const e of ["José.Álvaro@exemplo.com.br", "maria@universidade-são-paulo.edu.br", "ÅSA@x.se"]) {
      expect(scrubString(nfd(e))).toBe("[redacted]");
    }
  });

  it("texto NFD sem PII não é marcado como PII em segmento de URL", () => {
    expect(scrubUrl(`/cafe-${nfd("café")}/x`)).toBe(`/cafe-${nfd("café")}/x`);
  });

  it("e-mail NFD dentro de um segmento de URL vira :redacted", () => {
    expect(scrubUrl(`/p/${nfd("joão@exemplo.com")}/x`)).toBe("/p/:redacted/x");
  });
});

describe("5e. host e segmento ainda codificado viram :redacted", () => {
  it("host com PII vira :redacted (CPF no subdomínio)", () => {
    expect(scrubUrl("https://123.456.789-09.exemplo.com/a/b")).toBe("https://:redacted/a/b");
  });

  it("host limpo continua igual", () => {
    expect(scrubUrl("https://app.exemplo.com:8080/a")).toBe("https://app.exemplo.com:8080/a");
  });

  it("segmento codificado mais vezes que as passadas viram :redacted", () => {
    let seg = "joao@exemplo.com";
    for (let i = 0; i < 6; i++) seg = encodeURIComponent(seg);
    expect(scrubUrl(`https://site.com/${seg}`)).toBe("https://site.com/:redacted");
    expect(scrubUrl(`/p/${seg}/x`)).toBe("/p/:redacted/x");
  });

  it("codificação inofensiva (%20, %C3%A3) continua legível", () => {
    expect(scrubUrl("/a%20b/c%C3%A3o")).toBe("/a%20b/c%C3%A3o");
  });
});

describe("custo continua < 50 ms em 1 MB (com NFC e \\p{M})", () => {
  it.each([
    ["texto NFD", "ação ".normalize("NFD").repeat(200_000)],
    ["e-mails NFD", "joão@x.com ".normalize("NFD").repeat(95_325)],
    ["comum", "palavra ".repeat(131_072)],
  ])("%s", (_n, input) => {
    scrubString("joão@x.com ".repeat(100));
    scrubString("joão@x.com ".repeat(100));
    const t = performance.now();
    scrubString(input);
    expect(performance.now() - t).toBeLessThan(50);
  });
});
