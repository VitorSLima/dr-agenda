import { describe, expect, it } from "vitest";

import { isBlockedKey, redact, REDACTED, scrubString } from "./redact";

describe("1. e-mail com acento e Unicode", () => {
  it.each([
    "joão@x.com",
    "José.Álvaro+tag@exemplo.com.br",
    "ñandú_99@dominio.org",
    "maria@universidade-são-paulo.edu.br",
    "ÅSA@x.se",
  ])("redige %s sem sobrar o início do e-mail", (email) => {
    const out = scrubString(`contato ${email} fim`);
    expect(out).toBe(`contato ${REDACTED} fim`);
  });

  it("segue redigindo e-mail ASCII e mantém o texto em volta", () => {
    expect(scrubString("a: joao@exemplo.com, b: c@d.io fim")).toBe(`a: ${REDACTED}, b: ${REDACTED} fim`);
  });

  it("e-mail com acento em valor de objeto e como chave", () => {
    const out = JSON.stringify(redact({ msg: "falou com joão@x.com", "açaí@x.com": 1 }));
    expect(out).not.toContain("jo");
    expect(out).not.toContain("x.com");
    expect(out).not.toContain("açaí");
  });

  it("arroba solta e texto sem e-mail não mudam", () => {
    expect(scrubString("@usuario no chat, 5 @ 10")).toBe("@usuario no chat, 5 @ 10");
  });
});

describe("2. chaves de endereço e IP remoto", () => {
  it.each([
    "logradouro", "Logradouro", "complemento", "bairro", "remoteaddr", "remote_addr", "Remote-Addr",
    "enderecoLogradouro", "bairroCliente",
  ])("lista A: %s é bloqueada (contém)", (key) => {
    expect(isBlockedKey(key)).toBe(true);
  });

  it.each(["rua", "Rua", "RUA"])("lista B: %s é bloqueada (igual)", (key) => {
    expect(isBlockedKey(key)).toBe(true);
  });

  it("lista B só por igualdade: chaves que contêm 'rua' não são bloqueadas", () => {
    for (const key of ["ruadoido", "atrua", "struct", "pirua", "statusRuaCount", "truant"]) {
      expect(isBlockedKey(key)).toBe(false);
    }
  });

  it("redact troca o valor dessas chaves, aninhadas", () => {
    const out = redact({
      local: { rua: "Rua das Flores", bairro: "Centro", logradouro: "Av. Brasil", complemento: "ap 3" },
      headers2: { remoteaddr: "10.0.0.1" },
    });
    expect(out).toEqual({
      local: { rua: REDACTED, bairro: REDACTED, logradouro: REDACTED, complemento: REDACTED },
      headers2: { remoteaddr: REDACTED },
    });
  });
});

describe("3. senha=, token= e similares em texto livre", () => {
  it.each([
    ["senha=abc123", "senha"],
    ["password: hunter2", "password"],
    ["passwd=xyz", "passwd"],
    ["pwd=segredo", "pwd"],
    ["token=abcDEF123", "token"],
    ["secret : shhh", "secret"],
    ["api_key=AKIA123", "api_key"],
    ["api-key: AKIA123", "api-key"],
    ["apikey=AKIA123", "apikey"],
    ["SENHA=Maiuscula1", "SENHA"],
    ["access_token=ya29.a0", "access_token"],
  ])("%s: troca o valor e mantém o nome", (text) => {
    const out = scrubString(`erro no login ${text} fim`);
    const value = text.split(/[=:]\s*/)[1]!;
    expect(out).not.toContain(value);
    expect(out).toContain(REDACTED);
    expect(out.startsWith("erro no login ")).toBe(true);
    expect(out.endsWith(" fim")).toBe(true);
  });

  it("formato exato: nome e separador ficam, só o valor vira [redacted]", () => {
    expect(scrubString("senha=abc123")).toBe(`senha=${REDACTED}`);
    expect(scrubString("password: hunter2 e mais")).toBe(`password: ${REDACTED} e mais`);
  });

  it("JSON serializado em texto (aspas na chave e no valor)", () => {
    const out = scrubString('payload {"password":"hunter2","email2":"ok"}');
    expect(out).not.toContain("hunter2");
  });

  it("texto parecido sem '=' ou ':' não é alterado", () => {
    for (const s of ["a senha deve ter 8 caracteres", "token expirado", "tokenizer=lento? não", "secret_santa=1"]) {
      expect(scrubString(s)).toBe(s);
    }
  });

  it("é idempotente (scrubUrl/hasPii dependem disso)", () => {
    const once = scrubString("token=abc senha: 123");
    expect(scrubString(once)).toBe(once);
  });

  it("vale em query de erro pelo redact()", () => {
    const out = redact({ message: "falha ao conectar: password=hunter2 host=db" });
    expect(JSON.stringify(out)).not.toContain("hunter2");
  });
});

describe("4. custo: sem regressão", () => {
  const time = (fn: () => void) => {
    const t = performance.now();
    fn();
    return performance.now() - t;
  };
  // aquece o JIT para a medição refletir o regime estável
  const warm = () => scrubString("joão@x.com senha=abc " + "x".repeat(2000));

  it.each([
    ["1 MB de texto comum", "palavra ".repeat(131_072)],
    ["1 MB de uma palavra só", "a".repeat(1_048_576)],
    ["1 MB de acentos sem arroba", "ação ".repeat(209_716)],
    ["1 MB de 'senha' sem separador", "senha ".repeat(174_763)],
    ["1 MB de 'token' e espaços", "token" + " ".repeat(1_048_571)],
    ["1 MB de 'token=' repetido", "token=a ".repeat(131_072)],
    ["1 MB de arrobas e pontos", "a@".repeat(524_288)],
    ["1 MB de e-mails com acento", "joão@x.com ".repeat(95_325)],
  ])("%s em menos de 50 ms", (_nome, input) => {
    warm();
    warm();
    expect(input.length).toBeGreaterThanOrEqual(1_000_000);
    expect(time(() => scrubString(input))).toBeLessThan(50);
  });
});
