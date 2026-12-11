import { describe, expect, it } from "vitest";

import { scrubString, scrubUrl } from "./redact";

// Vetores comuns do Estudai (ciclo4.test.ts @1f2bf56) + casos próprios do decode de percent em laço.
describe("percent-decode: e-mail codificado com invisíveis (vetores do Estudai)", () => {
  it.each([
    "falha maria%E2%80%8B%40exemplo.com", // zero-width decodificado
    "falha maria%C2%AD%40exemplo.com", // soft hyphen
  ])("%s", (texto) => {
    expect(scrubString(texto)).toBe("falha [redacted]");
  });
});

describe("percent-decode: clip depois de dobrar (vetores do Estudai)", () => {
  it("expansão de caracteres de compatibilidade não passa do limite", () => {
    const out = scrubString("ﷺ".repeat(5000)); // ﷺ vira 18 caracteres
    expect(out.length).toBeLessThanOrEqual(8_192 + "[truncated]".length);
  });

  it("e-mail depois do limite normalizado não vaza por corte no meio", () => {
    const out = scrubString(`${"ﷺ ".repeat(600)}joao@exemplo.com`);
    expect(out).not.toContain("joao");
    expect(out).not.toMatch(/@exemplo/);
  });

  it("entrada enorme é linear (não normaliza megabytes)", () => {
    const t = performance.now();
    scrubString("a".repeat(5_000_000));
    expect(performance.now() - t).toBeLessThan(500);
  });
});

describe("percent-decode: laço até estabilizar (máx. 8 níveis)", () => {
  const deep = (levels: number) => {
    let s = "joao@exemplo.com";
    for (let i = 0; i < levels; i++) s = encodeURIComponent(s);
    return s;
  };

  it.each([1, 2, 3, 5, 8])("e-mail codificado em %i nível(is) sai", (n) => {
    expect(scrubString(`contato ${deep(n)} fim`)).toBe("contato [redacted] fim");
  });

  it("@ e ponto codificados em níveis diferentes na mesma string", () => {
    expect(scrubString("c joao%2540exemplo%252Ecom%2Ebr f")).toBe("c [redacted] f");
  });

  it("token= codificado sai", () => {
    expect(scrubString("falha token%3DSEGREDO123")).not.toContain("SEGREDO123");
  });

  it("segmento de caminho com e-mail em 8 níveis é :redacted", () => {
    expect(scrubUrl(`/u/${deep(8)}/a.js`)).toBe("/u/:redacted/a.js");
  });

  it("segmento que não estabiliza em 8 níveis não é provado limpo", () => {
    expect(scrubUrl(`/u/${deep(10)}/a.js`)).toBe("/u/:redacted/a.js");
  });
});

describe("percent-decode: sequência inválida e texto limpo ficam como estão", () => {
  it.each(["50%25 e 100% ok", "a%zz b%2", "%E2%80 truncado", "%FF%FE", "/materia/matem%C3%A1tica/aula", "a%20b"])("%s", (t) => {
    expect(scrubString(t)).toBe(t);
  });

  it("sequência inválida junto de %40 não esconde o e-mail", () => {
    expect(scrubString("c joao%40exemplo.com%FF fim")).not.toContain("exemplo");
    expect(scrubString("c joao%FF%40exemplo.com fim")).not.toContain("exemplo");
  });

  it("não lança com percent malformado em massa", () => {
    expect(() => scrubString("%".repeat(10_000) + "%E2%80".repeat(5_000))).not.toThrow();
  });

  it("%0A decodificado não vira quebra de linha na saída (log injection)", () => {
    const out = scrubString("linha1%0AERROR falso joao%40exemplo.com");
    expect(out).not.toMatch(/[\n\r]/);
    expect(out).not.toContain("exemplo");
  });
});

describe("percent-decode: custo linear", () => {
  it("1 MB de %41 repetido em menos de 200 ms", () => {
    const t = performance.now();
    scrubString("%41".repeat(350_000));
    expect(performance.now() - t).toBeLessThan(200);
  });

  it("aninhamento profundo de %25 em menos de 200 ms", () => {
    const t = performance.now();
    scrubString("%" + "25".repeat(100_000) + "40");
    expect(performance.now() - t).toBeLessThan(200);
  });
});
