import * as Sentry from "@sentry/nextjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "./logger";
import { scrubString,serializeError } from "./redact";
import { getSentryOptions, SENTRY_LOG_LEVELS } from "./sentry-shared";

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("c4: cartão com separador depois de 13 dígitos (fix do ciclo 4)", () => {
  it("16 dígitos com espaço a cada 4, começa com 15, não vaza", () => {
    const out = scrubString("cartão 1512 3456 7890 1234");
    expect(out).not.toContain("1512 3456");
    expect(out).not.toContain("7890");
  });

  it("16 dígitos com hífen após o 13º, começa com 19, não vaza", () => {
    expect(scrubString("cartão 1912345678901-234")).not.toContain("1912345678901");
  });

  it("19 dígitos com espaço após o 13º, começa com 15, não vaza", () => {
    expect(scrubString("cartão 1512345678901 2345 6789")).not.toContain("1512345678901");
  });

  it("14 dígitos com espaço após o 13º não vaza", () => {
    expect(scrubString("cartão 1512345678901 2")).not.toContain("1512345678901");
  });

  it("regressão: epoch de 13 dígitos seguido de texto continua sem redação", () => {
    expect(scrubString("ts 1512345678901 fim")).toContain("1512345678901");
  });
});

describe("c4: Key com quebra de linha e valor longo", () => {
  it("Key com valor em três linhas não vaza nenhuma linha", () => {
    const out = scrubString("Key (obs)=(Rua A\nBairro B\nJoao-ML3VALOR) already exists.");
    expect(out).not.toContain("ML3VALOR");
    expect(out).not.toContain("Bairro");
  });

  it("dois Key multilinha no mesmo texto não vazam", () => {
    const out = scrubString(
      "Key (a)=(X-AAVAL\nY) already exists. Key (b)=(Z-BBVAL\nW) já existe.",
    );
    expect(out).not.toContain("AAVAL");
    expect(out).not.toContain("BBVAL");
  });

  it("Chave pt-BR multilinha não vaza", () => {
    expect(scrubString("Chave (obs)=(Rua\nJoao-PTNLVAL) já existe.")).not.toContain("PTNLVAL");
  });

  it("valor de Key com 4000 caracteres não vaza o fim", () => {
    const out = scrubString(`Key (nome)=(${"x".repeat(4000)}Silva-TAILVAL) already exists.`);
    expect(out).not.toContain("TAILVAL");
  });
});

describe("c4: invalid input syntax (texto de banco)", () => {
  it("en com valor entre aspas não vaza", () => {
    expect(
      scrubString('invalid input syntax for type integer: "Maria-ENVAL"'),
    ).not.toContain("ENVAL");
  });

  it("pt-BR com valor entre aspas não vaza", () => {
    expect(
      scrubString('sintaxe de entrada é inválida para tipo integer: "Maria-PTVAL"'),
    ).not.toContain("PTVAL");
  });

  it("enum en não vaza", () => {
    expect(scrubString('invalid input value for enum mood: "Maria-ENUMVAL"')).not.toContain(
      "ENUMVAL",
    );
  });

  it("enum pt-BR não vaza", () => {
    expect(
      scrubString('valor de entrada é inválido para o tipo enum mood: "Maria-PENUMVAL"'),
    ).not.toContain("PENUMVAL");
  });

  it("tipo time com dois-pontos no valor não vaza", () => {
    expect(
      scrubString('invalid input syntax for type time: "10:30 Maria-TIMEVAL"'),
    ).not.toContain("TIMEVAL");
  });

  // Probe: aspas duplas dentro do valor. A regex para no primeiro '"' e o resto vaza.
  it("valor com aspas duplas internas não vaza o resto (nome tipo Maria \"JJ\" Silva)", () => {
    expect(
      scrubString('invalid input syntax for type integer: "Maria "JJ" Silva-QUOTVAL"'),
    ).not.toContain("QUOTVAL");
  });

  // Probe: quebra de linha dentro do valor. A regex de valor sem aspas para na quebra.
  it("valor com quebra de linha não vaza a segunda linha", () => {
    expect(
      scrubString('invalid input syntax for type integer: "Maria\nSilva-NLINVAL"'),
    ).not.toContain("NLINVAL");
  });

  it("Error com aspas internas no console (SDK real) não vaza", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const envelopes: unknown[] = [];
    Sentry.init({
      ...getSentryOptions(EU_DSN, "production")!,
      tracesSampleRate: 0,
      defaultIntegrations: false,
      integrations: [Sentry.consoleLoggingIntegration({ levels: [...SENTRY_LOG_LEVELS] })],
      transport: () => ({
        send: async (envelope: unknown) => {
          envelopes.push(envelope);
          return {};
        },
        flush: async () => true,
      }),
    });
    console.error(
      "caso aspas",
      new Error('invalid input syntax for type integer: "Maria "JJ" Silva-SDKQUOT"'),
    );
    await Sentry.flush(1000);
    await Sentry.close();
    expect(JSON.stringify(envelopes)).not.toContain("SDKQUOT");
  });

  it("logger com erro de banco e valor com aspas não vaza", () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((l: unknown) => {
      lines.push(String(l));
    });
    createLogger().error("falha", {
      err: new Error('invalid input syntax for type integer: "Maria "JJ" Silva-LOGQUOT"'),
    });
    expect(lines.join("\n")).not.toContain("LOGQUOT");
  });

  it("valor de invalid input com 600 caracteres não vaza a cauda (era pendência baixa)", () => {
    const out = scrubString(
      `invalid input syntax for type integer: "${"x".repeat(600)}Silva-PROBEVAL"`,
    );
    expect(out).not.toContain("PROBEVAL");
  });
});

describe("c4: classe PostgresError e cause no 10º nível", () => {
  it("PostgresError sem code, valor na mensagem, não vaza", () => {
    const err = Object.assign(new Error("valor rejeitado: Maria-PGVALOR"), {
      name: "PostgresError",
    });
    expect(serializeError(err).message).not.toContain("PGVALOR");
  });

  it("PostgreSQLError sem code, valor na mensagem, não vaza", () => {
    const err = Object.assign(new Error("valor rejeitado: Maria-PSQLVAL"), {
      name: "PostgreSQLError",
    });
    expect(serializeError(err).message).not.toContain("PSQLVAL");
  });

  it("formato pg (severity + routine, name 'error') sem code não vaza", () => {
    const err = Object.assign(new Error("valor rejeitado: Maria-SEVVALOR"), {
      name: "error",
      severity: "ERROR",
      routine: "_bt_check_unique",
    });
    expect(serializeError(err).message).not.toContain("SEVVALOR");
  });

  it("SQLSTATE 23505 no 10º nível da cause, com valor na mensagem externa, não vaza", () => {
    let e: Error = Object.assign(new Error("duplicate"), { code: "23505" });
    for (let i = 0; i < 8; i++) e = new Error(`camada ${i}`, { cause: e });
    const top = new Error("Falha ao salvar: valor Maria-D10VAL rejeitado", { cause: e });
    expect(serializeError(top).message).not.toContain("D10VAL");
  });

  it("SQLSTATE no 11º nível da cause (além do limite) não vaza a mensagem externa (era pendência baixa)", () => {
    let e: Error = Object.assign(new Error("duplicate"), { code: "23505" });
    for (let i = 0; i < 10; i++) e = new Error(`camada ${i}`, { cause: e });
    const top = new Error("Falha ao salvar: valor Maria-L11VAL rejeitado", { cause: e });
    expect(serializeError(top).message).not.toContain("L11VAL");
  });
});

describe("c4: cartão com separador de ponto (probe)", () => {
  // Probe: o regex de cartão só aceita espaço e hífen. Ponto (ex.: 4111.1111.1111.1111) não casa.
  it("cartão de 16 dígitos com pontos não vaza", () => {
    expect(scrubString("cartão 4111.1111.1111.1111")).not.toContain("4111.1111.1111.1111");
  });
});
