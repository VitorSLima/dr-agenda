import { describe, expect, it } from "vitest";

import {
  inferDbCode,
  isBlockedKey,
  redact,
  REDACTED,
  safeErrorMessage,
  scrubString,
  scrubUrl,
  serializeError,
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

describe("correções do ciclo 1 de QA", () => {
  it("chave com acento é bloqueada (NFD)", () => {
    for (const k of ["endereço", "conteúdo", "observação", "prontuário", "cartão", "Convênio"]) {
      expect(isBlockedKey(k), k).toBe(true);
    }
  });

  it("lista B: paciente, cliente, patient e customer só por igualdade", () => {
    for (const k of ["paciente", "Cliente", "patient", "customer"]) {
      expect(isBlockedKey(k), k).toBe(true);
    }
    for (const k of ["patientId", "clienteId", "customerId", "pacienteId"]) {
      expect(isBlockedKey(k), k).toBe(false);
    }
  });

  it("lista A: clientIp, remoteIp e userIp", () => {
    for (const k of ["clientIp", "remote_ip", "user-ip", "x-client-ip"]) {
      expect(isBlockedKey(k), k).toBe(true);
    }
  });

  it("telefone com espaço como separador", () => {
    expect(scrubString("ligar (11) 98765 4321 já")).toBe(`ligar ${REDACTED} já`);
    expect(scrubString("tel 11 98765 4321")).not.toContain("98765");
  });

  it("Bearer sem diferenciar maiúscula e minúscula", () => {
    for (const v of ["bearer abc.def", "BEARER abc.def", "Bearer abc.def"]) {
      expect(scrubString(`h: ${v} fim`)).not.toContain("abc.def");
    }
  });

  it("string enorme é limitada e processada rápido (sem custo quadrático)", () => {
    for (const big of ["x".repeat(200_000), "a.".repeat(100_000), "1 ".repeat(100_000)]) {
      const t = performance.now();
      const out = scrubString(big);
      expect(performance.now() - t).toBeLessThan(200);
      expect(out.length).toBeLessThan(20_000);
    }
  });

  it("e-mail com parte local gigante não trava", () => {
    const t = performance.now();
    scrubString(`${"a".repeat(5_000)}@`);
    expect(performance.now() - t).toBeLessThan(100);
  });

  it("path com PII em percent-encoding vira :redacted", () => {
    expect(scrubUrl("/pacientes/joao%40exemplo.com/x")).toBe("/pacientes/:redacted/x");
    expect(scrubUrl("https://a.com/p/123%2E456%2E789-09")).toBe("https://a.com/p/:redacted");
  });

  it("percent-encoding inválido não lança", () => {
    expect(scrubUrl("/a/%E0%A4%A/b")).toBe("/a/%E0%A4%A/b");
  });

  it("inferDbCode reconhece mensagens de banco sem code", () => {
    expect(inferDbCode("duplicate key value violates unique constraint")).toBe("23505");
    expect(inferDbCode("violates foreign key constraint")).toBe("23503");
    expect(inferDbCode("null value in column x violates not-null constraint")).toBe("23502");
    expect(inferDbCode("Key (nome)=(Maria Silva) already exists.")).toBe("23505");
    expect(inferDbCode("tudo certo")).toBeUndefined();
  });

  it("erro de banco sem code nem Prisma no nome vira tipo + código inferido", () => {
    const e = new Error("Key (nome)=(Maria Silva) already exists.");
    expect(safeErrorMessage(e)).toBe("Error: 23505");
    const f = new Error('relation "pacientes" does not exist');
    expect(safeErrorMessage(f)).not.toContain("pacientes");
  });

  it("redact tem orçamento de nós: referências compartilhadas não explodem", () => {
    // Medida determinística (sem relógio): conta quantos nós a travessia visita. Cada nó é um Proxy
    // que soma 1 quando suas chaves são lidas (uma vez por nó visitado). Sem o orçamento o grafo
    // compartilhado (6 filhos iguais por nível, 8 níveis) seria percorrido 6^8 ≈ 1,7 milhão de vezes.
    const MAX_NODES = 2_000;
    let visited = 0;
    const counted = (target: Record<string, unknown>) =>
      new Proxy(target, {
        ownKeys(t) {
          visited++;
          return Reflect.ownKeys(t);
        },
      });
    let node: Record<string, unknown> = counted({ leaf: 1 });
    for (let i = 0; i < 8; i++) {
      const next: Record<string, unknown> = {};
      for (let j = 0; j < 6; j++) next[`k${j}`] = node;
      node = counted(next);
    }
    const out = JSON.stringify(redact(node));
    expect(visited).toBeGreaterThan(100); // a travessia aconteceu (o teste não é vacuoso)
    expect(visited).toBeLessThanOrEqual(MAX_NODES);
    expect(out).toContain("[truncated]");
  });
});

describe("correções do ciclo 2 de QA", () => {
  it("corte por tamanho não deixa e-mail pela metade", () => {
    const out = scrubString("x".repeat(8185) + "joao@exemplo.com");
    expect(out).not.toContain("joao");
    expect(out).toMatch(/\[truncated\]$/);
    const spaced = scrubString("a ".repeat(4095) + "joao@exemplo.com depois");
    expect(spaced).not.toContain("joao");
  });

  it("corte por tamanho não deixa pedaço de telefone nem de CPF no fim", () => {
    const out = scrubString("a ".repeat(4090) + "ligar 11 98765");
    expect(out).not.toMatch(/\d{2}\s98765|98765/);
    expect(scrubString("b".repeat(10) + " 123.456")).toBe("b".repeat(10) + " 123.456");
  });

  it("texto que cabe no limite não é cortado", () => {
    const text = "palavra ".repeat(1000);
    expect(scrubString(text)).toBe(text);
  });

  it("path: decodifica repetidamente até estabilizar (até 3 passadas)", () => {
    expect(scrubUrl("/p/joao%2540exemplo.com")).toBe("/p/:redacted");
    expect(scrubUrl("/p/joao%252540exemplo.com")).toBe("/p/:redacted");
  });

  it("path: % solto ou sequência inválida não desliga a decodificação do resto", () => {
    expect(scrubUrl("/p/joao%40exemplo.com%")).toBe("/p/:redacted");
    expect(scrubUrl("/p/%zzjoao%40exemplo.com")).toBe("/p/:redacted");
    expect(scrubUrl("/p/100%/ok")).toBe("/p/100%/ok");
  });

  it("telefone: 9 solto, ponto e separadores mistos", () => {
    for (const phone of ["(11) 9 8765-4321", "11 9 8765 4321", "11.98765.4321", "+55 (11) 9.8765-4321", "11-98765-4321"]) {
      expect(scrubString(`fone ${phone} fim`), phone).toBe(`fone ${REDACTED} fim`);
    }
  });

  it("telefone: não pega datas, horas, versões nem valores", () => {
    for (const text of ["2026-12-09", "12:30:45", "v1.22.333", "R$ 1234,56", "pedido 12345", "ts 2026-12-09T10:20:30.123Z"]) {
      expect(scrubString(text), text).toBe(text);
    }
  });

  it("erro de banco em português, sem code, vira tipo + código", () => {
    expect(safeErrorMessage(new Error("Chave (nome)=(Maria Silva) já existe."))).toBe("Error: 23505");
    expect(safeErrorMessage(new Error('sintaxe de entrada é inválida para o tipo integer: "Maria"'))).toBe("Error: 22P02");
    expect(safeErrorMessage(new Error('a relação "pacientes" não existe'))).toBe("Error: 42P01");
  });

  it("invalid input syntax sem code não vaza o valor", () => {
    const msg = safeErrorMessage(new Error('invalid input syntax for type integer: "Maria Silva"'));
    expect(msg).toBe("Error: 22P02");
  });

  it("erro com formato do pg (severity + routine) é de banco mesmo sem code e com texto desconhecido", () => {
    const e = Object.assign(new Error("texto qualquer com Maria Silva"), {
      severity: "ERROR",
      routine: "ExecConstraints",
    });
    expect(safeErrorMessage(e)).toBe("Error: error");
    expect(JSON.stringify(serializeError(e))).not.toContain("Maria");
  });

  it("erro de banco no cause reduz o erro externo", () => {
    const e = new Error("falhou", { cause: new Error("Key (email)=(a@b.com) already exists.") });
    expect(safeErrorMessage(e)).toBe("Error: 23505");
  });

  it("erro comum que cita 'key' não é tratado como banco", () => {
    expect(safeErrorMessage(new Error("API key inválida"))).toBe("API key inválida");
  });

  it("chaves: plural e largura cheia", () => {
    for (const k of ["pacientes", "clientes", "patients", "customers", "ｅｍａｉｌ", "ｔｏｋｅｎ"]) {
      expect(isBlockedKey(k), k).toBe(true);
    }
    expect(isBlockedKey("patientsCount")).toBe(false);
  });
});

describe("ciclo 3: erro de banco em qualquer texto, chaves e nomes de classe", () => {
  it("scrubString mantém a coluna e apaga tudo depois de Key/Chave (col)=", () => {
    expect(scrubString("Key (email)=(a b@c.d) already exists.")).toBe(
      `Key (email)= ${REDACTED}`,
    );
    expect(scrubString("Chave (nome)=(Maria Silva) já existe.")).toBe(
      `Chave (nome)= ${REDACTED}`,
    );
  });

  it("scrubString corta o argumento do Prisma e os parâmetros do drizzle", () => {
    const prisma = scrubString('x\nInvalid `prisma.paciente.create()` invocation:\n{ nome: "Maria" }');
    expect(prisma).not.toContain("Maria");
    const drizzle = scrubString('Failed query: insert into "p" values ($1)\nparams: Maria');
    expect(drizzle).not.toContain("Maria");
  });

  it("redact aplica os regex às chaves", () => {
    expect(JSON.stringify(redact({ "a@b.com": 1 }))).not.toContain("a@b.com");
  });

  it("nome de classe de banco e causa funda viram só o tipo", () => {
    class QueryFailedError extends Error {
      name = "QueryFailedError";
    }
    expect(safeErrorMessage(new QueryFailedError("Maria"))).toBe("QueryFailedError: error");
    let e: Error = Object.assign(new Error("x"), { code: "23505" });
    for (let i = 0; i < 6; i++) e = Object.assign(new Error("camada"), { cause: e });
    expect(safeErrorMessage(e)).toBe("Error: 23505");
  });

  it("code de rede com 5 letras não é SQLSTATE e timestamp em ms não é cartão", () => {
    expect(safeErrorMessage(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }))).toBe("write EPIPE");
    expect(scrubString("ts 1733789012345")).toBe("ts 1733789012345");
    expect(scrubString("cartão 4111 1111 1111 1111")).toContain(REDACTED);
  });
});

describe("ciclo 4: cartão com sobra, Key multilinha, invalid input syntax", () => {
  it("timestamp em ms só escapa com exatamente 13 dígitos e nada depois", () => {
    expect(scrubString("ts 1733789012345")).toBe("ts 1733789012345");
    expect(scrubString("cartão 1512345678901 234")).not.toContain("1512345678901");
    expect(scrubString("cartão 1912345678901-2345")).not.toContain("1912345678901");
  });

  it("valor de Key com quebra de linha e mais de 512 caracteres sai redigido", () => {
    expect(scrubString("Key (obs)=(Rua A\nJoao) already exists.")).toBe(`Key (obs)= ${REDACTED}`);
    expect(scrubString(`Key (n)=(${"x".repeat(600)}FIM) already exists.`)).not.toContain("FIM");
  });

  it("invalid input syntax (en e pt-BR) perde o valor citado, inclusive em JSON escapado", () => {
    expect(scrubString('invalid input syntax for type integer: "Maria"')).toBe(
      `invalid input syntax for type integer: ${REDACTED}`,
    );
    expect(scrubString('sintaxe de entrada é inválida para tipo integer: "Maria"')).not.toContain("Maria");
    expect(scrubString('{"message":"invalid input syntax for type integer: \\"Maria\\"","name":"Error"}')).not.toContain("Maria");
  });
});

describe("ciclo 5: corte total depois do marcador, cartão com qualquer separador, cause além do limite", () => {
  it("aspas internas e quebra de linha no valor não deixam resto", () => {
    expect(scrubString('invalid input syntax for type integer: "Maria "JJ" Silva-X"')).toBe(
      `invalid input syntax for type integer: ${REDACTED}`,
    );
    expect(scrubString('sintaxe de entrada é inválida para tipo integer: "Maria\nSilva-Y"')).not.toContain("Silva");
  });

  it("cartão aceita ponto e barra como separador; timestamp de 13 dígitos continua intacto", () => {
    expect(scrubString("cartão 4111.1111.1111.1111")).not.toContain("4111");
    expect(scrubString("cartão 4111/1111/1111/1111")).not.toContain("4111");
    expect(scrubString("1512345678901.234")).not.toContain("1512345678901");
    expect(scrubString("ts 1733789012345")).toBe("ts 1733789012345");
    expect(scrubString("09/12/2026 14:30:45")).toBe("09/12/2026 14:30:45");
  });

  it("cause além do limite vira erro de banco desconhecido (mensagem vira o tipo)", () => {
    let e: Error = new Error("fundo");
    for (let i = 0; i < 12; i++) e = new Error(`camada ${i}`, { cause: e });
    const top = new Error("valor Maria-LONGO rejeitado", { cause: e });
    expect(safeErrorMessage(top)).toBe("Error: error");
  });
});

describe("NFKC no texto (Comandei #13 @036bfd3): ＠ largo e caracteres invisíveis", () => {
  it.each([
    ["＠ fullwidth", "joao＠exemplo.com"],
    ["U+200B no usuário", "jo​ao@exemplo.com"],
    ["U+200B no domínio", "joao@exe​mplo.com"],
    ["U+200B depois", "joao@exemplo.com​"],
    ["U+FEFF no meio", "jo﻿ao@exemplo.com"],
  ])("e-mail com %s sai redigido", (_nome, texto) => {
    const out = scrubString(`contato ${texto} fim`);
    expect(out).not.toContain("jo");
    expect(out).not.toContain("exemplo");
    expect(out).toContain("[redacted]");
  });

  it("texto sem PII só muda na forma (NFKC), sem perder palavras", () => {
    expect(scrubString("pedido cancelado na mesa 4")).toBe("pedido cancelado na mesa 4");
  });

  it("e-mail disfarçado em mensagem de exceção também sai", () => {
    expect(safeErrorMessage(new Error("falha para joao＠exemplo.com"))).not.toContain("joao");
  });

  it("e-mail depois de muitos invisíveis é pego (o corte vem depois de dobrar)", () => {
    const out = scrubString(`${"​".repeat(9_000)}joao@exemplo.com`);
    expect(out).not.toContain("joao");
    expect(out).not.toContain("exemplo");
  });

  it("saída tem teto depois de dobrar: ligaduras que expandem não passam de MAX + marca", () => {
    const out = scrubString("ﬃ ".repeat(50_000));
    expect(out.length).toBeLessThanOrEqual(8_192 + "[truncated]".length);
  });

  it("custo linear: 1 MB em menos de 50 ms", () => {
    for (const big of ["x".repeat(1_000_000), "＠ ".repeat(500_000), "​".repeat(1_000_000)]) {
      const t = performance.now();
      scrubString(big);
      expect(performance.now() - t).toBeLessThan(50);
    }
  });

  it.each(["joao%40x.com", "JOAO%40EXEMPLO.COM", "maria.silva%40exemplo.com.br"])("e-mail com @ codificado (%s) em texto sai", (email) => {
    const out = scrubString(`contato ${email} fim`);
    expect(out).toBe("contato [redacted] fim");
  });

  it("%40 sem e-mail em volta não é redigido", () => {
    expect(scrubString("uso em 40%40 dos casos")).toBe("uso em 40%40 dos casos");
  });

  it.each([
    "joao%2540exemplo.com",
    "joao%252540exemplo.com",
    "joao%40exemplo%2Ecom",
    "joao%40exemplo%2ecom",
    "joao%2540exemplo%252Ecom",
    "joao%40sub%2Eexemplo%2Ecom%2Ebr",
  ])("e-mail com @ ou ponto em %%-encoding (%s) sai inteiro", (email) => {
    expect(scrubString(`contato ${email} fim`)).toBe("contato [redacted] fim");
  });

  it("%25 em excesso não trava e não vira e-mail", () => {
    const t = performance.now();
    const out = scrubString(`joao${"%25".repeat(2_000)}40exemplo.com`);
    expect(performance.now() - t).toBeLessThan(200);
    expect(out).not.toContain("exemplo");
  });
});

