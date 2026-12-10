import type { Event } from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isBlockedKey, redact } from "./redact";
import { scrubEvent } from "./sentry-shared";

beforeEach(() => {
  const capture = () => {};
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});

afterEach(async () => {
  vi.restoreAllMocks();
});

describe("chaves aninhadas e falsos positivos", () => {
  it("bloqueia chave aninhada, em maiúscula, com _ e -, dentro de arrays e objetos profundos", () => {
    const out = JSON.stringify(
      redact({
        Paciente: { "E-Mail_Principal": "a@b.com", lista: [{ CPF_titular: "123.456.789-09" }] },
        deep: { a: { b: { c: { Telefone: "11 99999-0000" } } } },
      }),
    );
    expect(out).not.toContain("a@b.com");
    expect(out).not.toContain("123.456.789-09");
    expect(out).not.toContain("99999-0000");
  });

  it("PII em profundidade acima do limite não sai (vira [max-depth])", () => {
    let node: Record<string, unknown> = { email: "fundo@exemplo.com" };
    for (let i = 0; i < 12; i++) node = { x: node };
    expect(JSON.stringify(redact(node))).not.toContain("fundo@exemplo.com");
  });

  it("falsos positivos da lista B: description e recipient não são bloqueados", () => {
    expect(isBlockedKey("description")).toBe(false);
    expect(isBlockedKey("recipient")).toBe(false);
  });

  it("objeto circular não derruba a redação", () => {
    const a: Record<string, unknown> = { nome: "Maria" };
    a.self = a;
    expect(() => redact(a)).not.toThrow();
    expect(JSON.stringify(redact(a))).not.toContain("Maria");
  });
});

describe("parâmetros circulares, arrays, chaves e Map", () => {
  it("objeto circular com e-mail não vaza", () => {
    const c: Record<string, unknown> = { email: "circ@x.com" };
    c.self = c;
    expect(JSON.stringify(redact({ c }))).not.toContain("circ@x.com");
  });

  it("array com e-mail, inclusive aninhado, não vaza", () => {
    expect(JSON.stringify(redact(["arr@x.com", { a: ["deep@x.com"] }]))).not.toContain("@x.com");
  });

  it("e-mail usado como chave de objeto não vaza", () => {
    expect(JSON.stringify(redact({ "chave@x.com": 1 }))).not.toContain("chave@x.com");
  });

  it("getter que lança não derruba o log e o e-mail vizinho sai redigido", () => {
    const o = {
      get boom(): string {
        throw new Error("x");
      },
      email: "get@x.com",
    };
    expect(() => JSON.stringify(redact(o))).not.toThrow();
    expect(JSON.stringify(redact(o))).not.toContain("get@x.com");
  });

  it("Map e Set com e-mail não vazam", () => {
    const out = JSON.stringify(
      redact({ m: new Map([["k", "map@x.com"]]), s: new Set(["set@x.com"]) }),
    );
    expect(out).not.toContain("map@x.com");
    expect(out).not.toContain("set@x.com");
  });

  it("e-mail dentro de cause de erro não vaza", () => {
    const err = Object.assign(new Error("falha geral"), { cause: new Error("cause@x.com") });
    expect(JSON.stringify(redact({ err }))).not.toContain("cause@x.com");
  });
});

describe("listas e tags", () => {
  it("lista B: paciente, cliente, patient e customer são bloqueados por igualdade", () => {
    for (const k of ["paciente", "Cliente", "patient", "CUSTOMER"]) expect(isBlockedKey(k), k).toBe(true);
  });

  it("lista A: clientip, remoteip e userip são bloqueados", () => {
    for (const k of ["clientIp", "remote_ip", "user-ip"]) expect(isBlockedKey(k), k).toBe(true);
  });

  it("falsos positivos: description, recipient e os.name em tags continuam", () => {
    expect(isBlockedKey("description")).toBe(false);
    expect(isBlockedKey("recipient")).toBe(false);
    const ev = scrubEvent({ tags: { "os.name": "macOS", "browser.name": "Chrome" } } as unknown as Event);
    expect(ev?.tags).toEqual({ "os.name": "macOS", "browser.name": "Chrome" });
  });
});

describe("orçamento de nós", () => {
  it("grafo com referências compartilhadas termina rápido (k=8, profundidade 8)", () => {
    let n: Record<string, unknown> = { v: "joao@exemplo.com" };
    for (let i = 0; i < 8; i++) {
      const cur = n;
      n = Object.fromEntries(Array.from({ length: 8 }, (_, j) => [`k${j}`, cur]));
    }
    const t = performance.now();
    const out = JSON.stringify(redact({ x: n }));
    expect(performance.now() - t).toBeLessThan(2000);
    expect(out).not.toContain("joao@exemplo.com");
  });
});
