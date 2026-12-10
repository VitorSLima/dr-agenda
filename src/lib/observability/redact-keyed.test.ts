import { describe, expect, it } from "vitest";

import { redact, REDACTED, scrubString } from "./redact";

// Ciclo 1 do QA (redact-qa.test.ts cobre os casos base). Aqui: variações e os itens antigos da mesma família.
describe("senha/token: JSON escapado (aspas \\\")", () => {
  it("1 e 2 níveis de serialização, com aspas simples e senha com espaço", () => {
    const body = { senha: "abc 123 xyz", token: "t0k", password: "hunter2" };
    const once = JSON.stringify(body);
    const twice = JSON.stringify({ raw: once });
    const thrice = JSON.stringify({ outer: twice });
    for (const s of [once, twice, thrice]) {
      const out = scrubString(s);
      for (const secret of ["abc", "123 xyz", "xyz", "t0k", "hunter2"]) expect(out).not.toContain(secret);
    }
  });

  it("mantém o resto do JSON legível: só o valor troca", () => {
    const out = scrubString(JSON.stringify({ raw: JSON.stringify({ senha: "abc123", nome2: "ok" }) }));
    expect(out).toBe(`{"raw":"{\\"senha\\":\\"${REDACTED}\\",\\"nome2\\":\\"ok\\"}"}`);
  });

  it("valor com aspa escapada dentro (aspas comuns)", () => {
    const out = scrubString('{"senha":"ab\\"cd efg","x":1}');
    expect(out).not.toContain("cd");
    expect(out).not.toContain("efg");
    expect(out).toContain('"x":1');
  });

  it("aspas simples", () => {
    expect(scrubString("{'password': 'my secret pass', 'a': 1}")).toBe(`{'password': '${REDACTED}', 'a': 1}`);
  });

  it("redact() em string aninhada", () => {
    const out = JSON.stringify(redact({ a: { b: [JSON.stringify({ api_key: "AKIA 99" })] } }));
    expect(out).not.toContain("AKIA");
    expect(out).not.toContain("99");
  });
});

describe("senha/token: valor com mais de uma palavra, sem aspas", () => {
  it("vai até o fim da linha", () => {
    expect(scrubString("password: correct horse battery")).toBe(`password: ${REDACTED}`);
    expect(scrubString("falha\nsenha=uma frase longa\noutra linha")).toBe(`falha\nsenha=${REDACTED}\noutra linha`);
  });

  it.each([
    ["&", "token=abc def&page=2"],
    [",", "token=abc def, host=db"],
    [";", "senha=abc def; path=/"],
    ["& colado", "senha=ab&RESTOSEGREDO"],
    [", colado", "senha=abcSEGREDO,RESTOSEGREDO"],
    ["; colado", "password=ab;RESTOSEGREDO"],
  ])("separador %s não encerra o valor sem aspas: vai até o fim da linha", (_s, input) => {
    const key = input.slice(0, input.indexOf("=") + 1);
    expect(scrubString(input)).toBe(`${key}${REDACTED}`);
  });

  it("a linha seguinte não é tocada", () => {
    expect(scrubString("senha=ab&cd\nhost=db")).toBe(`senha=${REDACTED}\nhost=db`);
    expect(scrubString("senha=ab,cd\r\nhost=db")).toBe(`senha=${REDACTED}\r\nhost=db`);
  });

  it("\\r solto não encerra o valor (o resto da linha também é valor)", () => {
    const out = scrubString("senha=abc\rdef ghi");
    expect(out).toBe(`senha=${REDACTED}`);
  });

  it("aspa aberta e nunca fechada: cai na regra sem aspas (não vaza)", () => {
    const out = scrubString('senha="abc def');
    expect(out).not.toContain("abc");
    expect(out).not.toContain("def");
  });

  it("valor vazio não vira [redacted] sozinho", () => {
    expect(scrubString("senha=\nproxima")).toBe("senha=\nproxima");
    expect(scrubString("token:")).toBe("token:");
  });

  it("falsos positivos continuam intactos", () => {
    for (const s of ["token expirado", "Tokens: 3", "token_type=bearer-ish", "a senha deve ter 8 caracteres"]) {
      expect(scrubString(s)).toBe(s);
    }
  });
});

describe("Authorization Basic / Token / Digest", () => {
  it.each([
    "Authorization: Basic dXNlcjpwYXNz",
    "authorization=Basic dXNlcjpwYXNz",
    "Authorization: token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "Authorization: Digest username=joao, realm=x, response=abc123",
    "Proxy-Authorization: Basic dXNlcjpwYXNz",
  ])("%s", (header) => {
    const out = scrubString(`req falhou ${header}`);
    expect(out).toMatch(/^req falhou .*authorization.{1,2}\[redacted\]$/i);
    for (const secret of ["dXNlcjpwYXNz", "ghp_", "abc123", "joao"]) expect(out).not.toContain(secret);
  });

  it("em JSON (aspas e aspas escapadas)", () => {
    expect(scrubString('{"authorization":"Basic dXNlcjpwYXNz","x":1}')).toBe(`{"authorization":"${REDACTED}","x":1}`);
    expect(scrubString(JSON.stringify({ raw: JSON.stringify({ Authorization: "token ghp_abc def" }) }))).not.toMatch(/ghp_|def/);
  });

  it("Bearer continua funcionando", () => {
    expect(scrubString("Authorization: Bearer abc.def-ghi")).toBe(`Authorization: ${REDACTED}`);
  });

  it("prosa sem separador colado não muda", () => {
    expect(scrubString("a authorization expirou")).toBe("a authorization expirou");
  });
});

describe("cookie e session=", () => {
  it.each([
    ["cookie: session=abc123", "abc123"],
    ["Cookie: theme=dark; session=abc123; other=zzz", "zzz"],
    ["Set-Cookie: sid=abc123; Path=/; HttpOnly", "abc123"],
    ["cookies: a=1; b=2", "b=2"],
  ])("%s", (text, secret) => {
    const out = scrubString(`req ${text}`);
    expect(out).not.toContain(secret);
    expect(out).not.toContain("abc123");
    expect(out.startsWith("req ")).toBe(true);
  });

  it("session, sessionId e session_id aceitam = e :, com ou sem aspas na chave", () => {
    expect(scrubString("GET /a?session=abc123&x=1")).toBe(`GET /a?session=${REDACTED}`);
    expect(scrubString("sessionid=abc123 ok")).toBe(`sessionid=${REDACTED}`);
    expect(scrubString("session_id: abc123")).toBe(`session_id: ${REDACTED}`);
    expect(scrubString("sessionId = abc123")).toBe(`sessionId = ${REDACTED}`);
    expect(scrubString("session: abc123")).toBe(`session: ${REDACTED}`);
  });

  it("sessionId e session em JSON (com dois-pontos), simples e escapado", () => {
    expect(scrubString('{"sessionId":"SESSAOSEGREDO"}')).toBe(`{"sessionId":"${REDACTED}"}`);
    expect(scrubString("{'session_id': 'SESSAOSEGREDO'}")).toBe(`{'session_id': '${REDACTED}'}`);
    const twice = JSON.stringify({ raw: JSON.stringify({ sessionId: "SESSAO SEGREDO" }) });
    expect(scrubString(twice)).not.toMatch(/SESSAO|SEGREDO/);
  });

  it("'session' sem separador colado é prosa e não muda", () => {
    for (const s of ["session expired", "a session ended", "sessions: 5"]) expect(scrubString(s)).toBe(s);
  });

  it("em JSON de cookie", () => {
    expect(scrubString('{"cookie":"session=abc123; theme=dark"}')).toBe(`{"cookie":"${REDACTED}"}`);
  });
});

describe("aspa escapada dentro de JSON serializado várias vezes", () => {
  it("2 e 3 níveis: a aspa do valor não encerra o valor antes da hora", () => {
    for (const levels of [1, 2, 3, 4]) {
      let text = JSON.stringify({ senha: 'ab"cd ef\\gh' });
      for (let i = 1; i < levels; i++) text = JSON.stringify({ raw: text });
      const out = scrubString(text);
      for (const part of ["ab", "cd", "ef", "gh"]) expect(out).not.toContain(part);
    }
  });

  it("o texto depois do valor sobrevive", () => {
    const text = JSON.stringify({ raw: JSON.stringify({ senha: 'ab"cd', depois: "ok" }) });
    const out = scrubString(text);
    expect(out).not.toMatch(/ab|cd/);
    expect(out).toContain("depois");
    expect(out).toContain("ok");
  });

  it("barras em par antes da aspa comum fecham o valor", () => {
    expect(scrubString('{"senha":"ab\\\\","x":"keep"}')).toBe(`{"senha":"${REDACTED}","x":"keep"}`);
  });
});

describe("idempotência e custo", () => {
  it("scrubString(scrubString(x)) === scrubString(x)", () => {
    for (const s of [
      "password: correct horse battery",
      JSON.stringify({ raw: JSON.stringify({ senha: "abc 123" }) }),
      "Authorization: Basic abc, cookie: session=abc; x=1",
      "token=abc&senha=\"a b\"; secret='c d'",
    ]) {
      const once = scrubString(s);
      expect(scrubString(once)).toBe(once);
    }
  });

  it.each([
    ["senha=\" repetido", 'senha="'.repeat(150_000)],
    ["senha=\\\" repetido", 'senha=\\"'.repeat(130_000)],
    ["senha= repetido", "senha=a ".repeat(131_072)],
    ["cookie: repetido", "cookie: a=1; ".repeat(80_000)],
    ["session= repetido", "session=a ".repeat(105_000)],
    ["barras e aspas", '{\\"senha\\":\\\\\\"'.repeat(60_000)],
    ["\\r sem \\n", "senha=a\r".repeat(131_072)],
    ["aspas simples sem fechar", "token='a ".repeat(120_000)],
  ])("1 MB: %s < 50 ms", (_n, input) => {
    scrubString(input.slice(0, 20_000));
    const t = performance.now();
    scrubString(input);
    expect(performance.now() - t).toBeLessThan(50);
  });
});
