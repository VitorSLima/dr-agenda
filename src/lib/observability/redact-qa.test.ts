import { describe, expect, it } from "vitest";

import { redact,scrubString } from "@/lib/observability/redact";

// QA fix/redact-ajustes: vazamentos médios da regra nova de senha/token (aceite 3).
describe("regra de senha/token: vazamentos médios (QA)", () => {
  it("JSON serializado dentro de string (aspas escapadas) não vaza o valor da senha", () => {
    // JSON.stringify de um body dentro de uma mensagem de log: vira \"senha\":\"abc123\"
    const msg = JSON.stringify({ raw: JSON.stringify({ senha: "abc123" }) });
    expect(scrubString(msg)).not.toContain("abc123");
  });

  it("JSON serializado dentro de string com password não vaza o valor", () => {
    const msg = JSON.stringify({ raw: JSON.stringify({ password: "hunter2" }) });
    expect(scrubString(msg)).not.toContain("hunter2");
  });

  it("senha com espaço em texto livre não vaza o resto do valor", () => {
    const out = scrubString("password: correct horse battery");
    expect(out).not.toContain("horse");
    expect(out).not.toContain("battery");
  });

  it("senha com espaço dentro de JSON não vaza o resto do valor", () => {
    const out = scrubString('{"senha":"abc def"}');
    expect(out).not.toContain("def");
  });

  it("redact() em objeto com string de JSON escapado não vaza a senha", () => {
    const out = redact({ body: JSON.stringify({ senha: "abc123" }) });
    expect(JSON.stringify(out)).not.toContain("abc123");
  });
});
