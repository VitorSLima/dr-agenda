import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "./logger";
import { serializeError } from "./redact";

let lines: string[];

beforeEach(() => {
  lines = [];
  const capture = (line: string) => {
    lines.push(String(line));
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});

afterEach(async () => {
  vi.restoreAllMocks();
});

describe("logger", () => {
  // Contrato da seção 4: userId é só o id interno. Hoje o valor vai cru para o log,
  // então um e-mail passado por engano como userId sai inteiro (logger.ts, ids sem scrubString).
  it("userId com e-mail não vai ao log", () => {
    createLogger().info("acesso", { userId: "joao@exemplo.com" });
    expect(lines.join("\n")).not.toContain("joao@exemplo.com");
  });

  // Achado de custo: scrubString é quadrático em palavras longas sem "@" (~190 ms a 20 KB).
  it("mensagem de 20 KB gera uma linha JSON válida", () => {
    createLogger().info("x".repeat(20_000));
    expect(lines).toHaveLength(1);
    expect(() => JSON.parse(lines[0])).not.toThrow();
  });

  it("cada evento é uma linha JSON, mesmo com quebra de linha no conteúdo", () => {
    createLogger().info("linha1\nlinha2", { route: "/a\nb" });
    expect(lines).toHaveLength(1);
    expect(() => JSON.parse(lines[0])).not.toThrow();
  });
});

describe("logger com userId", () => {
  it("userId com e-mail é redigido no log", () => {
    createLogger().info("acesso", { userId: "joao@exemplo.com" });
    expect(lines.join("\n")).not.toContain("joao@exemplo.com");
  });

  it("serializeError sem code e sem hint não expõe o cause", () => {
    const err = new Error("falhou", { cause: new Error("Key (email)=(a@b.com) already exists.") });
    expect(JSON.stringify(serializeError(err))).not.toContain("a@b.com");
  });
});
