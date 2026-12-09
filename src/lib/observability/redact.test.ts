import { describe, expect, it } from "vitest";

import {
  isBlockedKey,
  redact,
  REDACTED,
  safeErrorMessage,
  scrubString,
  scrubUrl,
} from "@/lib/observability/redact";

describe("isBlockedKey", () => {
  it("lista A: bloqueia se contém, normalizando caixa, _ - e espaço", () => {
    for (const k of [
      "Email",
      "user_email",
      "patient-phone",
      "Nome Completo",
      "cpf",
      "accessToken",
      "x-forwarded-for",
      "Authorization",
      "prontuario",
      "databaseUrl",
    ]) {
      expect(isBlockedKey(k), k).toBe(true);
    }
  });

  it("lista B: bloqueia só se igual (não pega description, recipient)", () => {
    for (const k of ["ip", "RG", "key", "code", "body", "query", "user", "headers"]) {
      expect(isBlockedKey(k), k).toBe(true);
    }
    for (const k of ["description", "recipient", "userId", "requestId", "route", "keyword"]) {
      expect(isBlockedKey(k), k).toBe(false);
    }
  });
});

describe("scrubString", () => {
  const cases: Record<string, string> = {
    email: "contato joao.silva+x@exemplo.com.br fim",
    cpf: "cpf 123.456.789-09 fim",
    cpfSemMascara: "cpf 12345678909 fim",
    cnpj: "cnpj 12.345.678/0001-95 fim",
    telefone: "tel (11) 98765-4321 fim",
    telefone2: "tel +55 11 98765-4321 fim",
    cartao: "cartao 4111 1111 1111 1111 fim",
    jwt: "jwt eyJhbGciOi.eyJzdWIiOi.abc-DEF_123 fim",
    bearer: "Authorization: Bearer abc.def-123/xyz= fim",
    stripe: "chave sk_live_51Habc123 fim whsec_abc123XYZ",
    urlSenha: "postgres://user:s3nha@host:5432/db",
  };
  for (const [name, input] of Object.entries(cases)) {
    it(`remove ${name}`, () => {
      const out = scrubString(input);
      expect(out).toContain(REDACTED);
      expect(out).not.toMatch(
        /joao|123\.456|12345678909|12\.345|98765|4111|eyJhb|abc\.def|sk_live|whsec_|s3nha/,
      );
    });
  }

  it("mantém texto sem dado pessoal", () => {
    expect(scrubString("falha ao salvar agendamento")).toBe("falha ao salvar agendamento");
  });
});

describe("scrubUrl", () => {
  it("remove query e fragmento", () => {
    expect(scrubUrl("https://app.com/a/b?email=x@y.com&t=1#frag")).toBe("https://app.com/a/b");
  });
  it("troca segmentos com PII por :redacted", () => {
    expect(scrubUrl("/pacientes/123.456.789-09/consultas?x=1")).toBe("/pacientes/:redacted/consultas");
  });
  it("lida com URL inválida", () => {
    expect(scrubUrl("nao é url?a=1#b")).toBe("nao é url");
  });
});

describe("redact", () => {
  it("troca valores de chaves bloqueadas e aplica regex em strings soltas", () => {
    const out = redact({
      email: "a@b.com",
      nested: [{ cpf: "1" }],
      msg: "ligar (11) 98765-4321",
      count: 3,
      ok: "sim",
    });
    expect(out).toEqual({
      email: REDACTED,
      nested: [{ cpf: REDACTED }],
      msg: `ligar ${REDACTED}`,
      count: 3,
      ok: "sim",
    });
  });
});

describe("safeErrorMessage", () => {
  it("erro Prisma vira tipo: code", () => {
    const e = Object.assign(new Error("Unique on email=a@b.com"), {
      name: "PrismaClientKnownRequestError",
      code: "P2002",
    });
    expect(safeErrorMessage(e)).toBe("PrismaClientKnownRequestError: P2002");
  });
  it("erro do pg (SQLSTATE) vira tipo: code, sem o detalhe com valores", () => {
    const e = Object.assign(new Error('duplicate key Key (email)=(a@b.com) already exists'), {
      name: "error",
      code: "23505",
      detail: "Key (email)=(a@b.com) already exists.",
    });
    expect(safeErrorMessage(e)).toBe("error: 23505");
  });
  it("erro do drizzle com cause do pg usa o code do cause", () => {
    const cause = Object.assign(new Error("x a@b.com"), { code: "23505" });
    const e = new Error("Failed query: insert into t values ($1) params: a@b.com", { cause });
    expect(safeErrorMessage(e)).toBe("Error: 23505");
  });
  it("Failed query sem code não vaza a query", () => {
    const e = new Error("Failed query: select * params: 123.456.789-09");
    expect(safeErrorMessage(e)).toBe("Error: query-failed");
  });
  it("erro comum passa pelos regex", () => {
    expect(safeErrorMessage(new Error("falhou para a@b.com"))).toBe(`falhou para ${REDACTED}`);
  });
  it("valor não Error", () => {
    expect(safeErrorMessage("texto 123.456.789-09")).toBe(`texto ${REDACTED}`);
  });
});
