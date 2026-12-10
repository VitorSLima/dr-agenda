import { describe, expect, it } from "vitest";

import { scrubString } from "@/lib/observability/redact";

// QA ciclo 3 (fix/redact-ajustes 216ef26): regras do ciclo 2 que passaram, travadas para regressão.
describe("separadores, session e \\r (QA ciclo 3)", () => {
  it("\\r solto não encerra o valor da senha", () => {
    expect(scrubString("senha=abc\rSEGREDOCR")).not.toContain("SEGREDOCR");
  });

  it("valor sem aspas acaba no fim da linha; linha seguinte fica", () => {
    const out = scrubString("senha=abc\r\nLINHA2");
    expect(out).not.toContain("abc");
    expect(out).toContain("LINHA2");
  });

  it("session com ':' (colado e com espaço) não vaza o valor", () => {
    expect(scrubString("session:SESSAOSEGREDO")).not.toContain("SESSAOSEGREDO");
    expect(scrubString("session : SESSAOSEGREDO")).not.toContain("SESSAOSEGREDO");
  });

  it("sessionId em JSON com aspa simples não vaza o valor", () => {
    expect(scrubString("{'sessionId':'SESSAOSEGREDO'}")).not.toContain("SESSAOSEGREDO");
  });

  it("aspa dentro do valor em JSON de 2 e 3 níveis não vaza o resto", () => {
    const two = JSON.stringify({ a: JSON.stringify({ senha: 'ab"RESTOSEGREDO' }) });
    const three = JSON.stringify({ a: JSON.stringify({ b: JSON.stringify({ senha: 'ab"RESTOSEGREDO' }) }) });
    expect(scrubString(two)).not.toContain("RESTOSEGREDO");
    expect(scrubString(three)).not.toContain("RESTOSEGREDO");
  });

  it("falsos positivos da regra de session continuam fora (prosa sem separador colado)", () => {
    expect(scrubString("session expired")).toBe("session expired");
    expect(scrubString("sessions: 5")).toBe("sessions: 5");
  });
});
