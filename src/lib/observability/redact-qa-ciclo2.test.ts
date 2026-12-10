import { describe, expect, it } from "vitest";

import { scrubString } from "@/lib/observability/redact";

// QA ciclo 2 (fix/redact-ajustes d0e1f7f): vazamentos médios que sobraram.
describe("senha com separador e sessão em JSON (QA ciclo 2)", () => {
  it("senha sem aspas com vírgula não vaza o trecho depois da vírgula", () => {
    expect(scrubString("senha=abcSEGREDO,RESTOSEGREDO")).not.toContain("RESTOSEGREDO");
  });

  it("senha sem aspas com ponto e vírgula não vaza o trecho depois do ;", () => {
    expect(scrubString("password=ab;RESTOSEGREDO")).not.toContain("RESTOSEGREDO");
  });

  it("senha sem aspas com e comercial não vaza o trecho depois do &", () => {
    expect(scrubString("senha=ab&RESTOSEGREDO")).not.toContain("RESTOSEGREDO");
  });

  it("sessionId em JSON (com dois-pontos) não vaza o valor", () => {
    expect(scrubString('{"sessionId":"SESSAOSEGREDO"}')).not.toContain("SESSAOSEGREDO");
  });
});
