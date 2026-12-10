import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "./logger";
import { redact, scrubString, serializeError } from "./redact";
import { getSentryOptions, SENTRY_LOG_LEVELS } from "./sentry-shared";
import { primeSentryConsole } from "./sentry-test-utils";

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

beforeAll(primeSentryConsole);

afterEach(async () => {
  vi.restoreAllMocks();
  await Sentry.close();
});

describe("erros", () => {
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

  it("cause com e-mail não aparece no log (só name, message e stack do erro de topo)", () => {
    const err = new Error("falhou ao salvar", {
      cause: new Error("Key (email)=(a@b.com) already exists."),
    });
    const logger = createLogger();
    logger.error("falha", { err });
    expect(lines.join("\n")).not.toContain("a@b.com");
  });

  it("erro tipo pg (code 23505) com valores na mensagem vira tipo + code no log", () => {
    const err = Object.assign(new Error('Key (email)=(a@b.com) already exists.'), {
      code: "23505",
      name: "error",
    });
    createLogger().error("insert falhou", { err });
    const out = lines.join("\n");
    expect(out).not.toContain("a@b.com");
    expect(out).toContain("23505");
  });

  it("PrismaClientValidationError com CPF nos argumentos não vaza o CPF", () => {
    const err = new Error("Invalid invocation: where: { cpf: '123.456.789-09' }");
    err.name = "PrismaClientValidationError";
    expect(JSON.stringify(serializeError(err))).not.toContain("123.456.789-09");
  });

  it("erro com mensagem em PII não-Error (string solta) passa pelos regex", () => {
    createLogger().warn("aviso", { err: "falha para joao@exemplo.com" });
    expect(lines.join("\n")).not.toContain("joao@exemplo.com");
  });
});

describe("erro de banco por classe ou propriedades", () => {
  it("erro com severity e routine (formato do pg), sem code, não vaza o valor", () => {
    const err = Object.assign(new Error("Falha: valor Maria Silva rejeitado"), {
      severity: "ERROR",
      routine: "_bt_check_unique",
    });
    expect(serializeError(err).message).not.toContain("Maria Silva");
  });

  it("erro com nome de classe de banco (QueryFailedError), sem code, não vaza o valor", () => {
    class QueryFailedError extends Error {
      constructor(message: string) {
        super(message);
        this.name = "QueryFailedError";
      }
    }
    const err = new QueryFailedError("Falha: valor Maria Silva rejeitado");
    expect(serializeError(err).message).not.toContain("Maria Silva");
  });

  it("mensagem do Prisma que começa com quebra de linha não vaza o argumento", () => {
    const err = new Error(
      '\nInvalid `prisma.paciente.create()` invocation:\n\n{ data: { nome: "Maria Silva" } }',
    );
    expect(serializeError(err).message).not.toContain("Maria Silva");
  });

  it("código SQLSTATE a 5 níveis de profundidade, com valor na mensagem externa, não vaza", () => {
    let e: Error = Object.assign(new Error("duplicate"), { code: "23505" });
    for (let i = 0; i < 4; i++) e = Object.assign(new Error("camada"), { cause: e });
    const top = Object.assign(new Error("Falha ao salvar: valor Maria Silva rejeitado"), {
      cause: e,
    });
    expect(serializeError(top).message).not.toContain("Maria Silva");
  });

  it("mensagem 'Failed query' do drizzle com parâmetros não vaza", () => {
    const err = new Error(
      'Failed query: insert into "pacientes" ("nome") values ($1)\nparams: Maria Silva',
    );
    expect(serializeError(err).message).not.toContain("Maria Silva");
  });

  it("erro de rede com code de 5 letras (EPIPE) não é tratado como banco", () => {
    const err = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    expect(serializeError(err).message).toContain("write");
  });
});

describe("texto de banco em strings soltas", () => {
  it("valor de Key com quebra de linha não vaza", () => {
    const out = scrubString("Key (obs)=(Rua A\nJoao-NLVALOR) already exists.");
    expect(out).not.toContain("NLVALOR");
  });

  it("valor de Key com mais de 512 caracteres não vaza o fim", () => {
    const out = scrubString(`Key (nome)=(${"x".repeat(600)}Silva-FIMVALOR) already exists.`);
    expect(out).not.toContain("FIMVALOR");
  });

  it("valor de Key com parênteses internos não vaza", () => {
    expect(scrubString("Key (nome)=(Maria (Silva)) already exists.")).not.toContain("Maria");
  });

  it("chave e valor pt-BR com 'já existe' não vazam o valor", () => {
    expect(scrubString("Chave (nome)=(Maria-PTVALOR) já existe.")).not.toContain("PTVALOR");
  });
});

describe("erro de banco sem code, no logger e no console (SDK real)", () => {
  it("invalid input syntax com valor no logger não vaza", () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((l: unknown) => {
      lines.push(String(l));
    });
    createLogger().error("falha", {
      err: new Error('invalid input syntax for type integer: "Maria-INVALVALOR"'),
    });
    expect(lines.join("\n")).not.toContain("INVALVALOR");
  });

  it("erro de banco pt-BR com valor no logger não vaza", () => {
    expect(
      serializeError(new Error('sintaxe de entrada é inválida para tipo integer: "Maria-PTVALOR"'))
        .message,
    ).not.toContain("PTVALOR");
  });

  it("chave com e-mail no logger não vaza", () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((l: unknown) => {
      lines.push(String(l));
    });
    createLogger().info("x", { "joao-chave@exemplo.com": 1 } as Record<string, unknown>);
    expect(lines.join("\n")).not.toContain("joao-chave@exemplo.com");
  });

  describe("Sentry Logs com transporte falso", () => {
    type Envelope = [unknown, [{ type: string }, { items?: unknown[] }][]];

    function initWithFakeTransport() {
      const envelopes: Envelope[] = [];
      const options = getSentryOptions(EU_DSN, "production")!;
      Sentry.init({
        ...options,
        tracesSampleRate: 0,
        defaultIntegrations: false,
        integrations: [Sentry.consoleLoggingIntegration({ levels: [...SENTRY_LOG_LEVELS] })],
        transport: () => ({
          send: async (envelope: unknown) => {
            envelopes.push(envelope as Envelope);
            return {};
          },
          flush: async () => true,
        }),
      });
      return envelopes;
    }

    afterEach(async () => {
      await Sentry.close();
    });

    it("invalid input syntax (en) e pt-BR de Error no console não vazam", async () => {
      const envelopes = initWithFakeTransport();
      console.error("caso en", new Error('invalid input syntax for type integer: "Maria-SDKEN"'));
      console.error(
        "caso pt",
        new Error('sintaxe de entrada é inválida para tipo integer: "Maria-SDKPT"'),
      );
      await Sentry.flush(1000);
      const sent = JSON.stringify(envelopes);
      const leaks = ["Maria-SDKEN", "Maria-SDKPT"].filter((s) => sent.includes(s));
      expect(leaks).toEqual([]);
    });
  });
});

describe("classe de erro e profundidade da cause (pendências)", () => {
  it("erro com nome de classe fora da regex (PostgresError), sem code, não vaza o valor", () => {
    const err = Object.assign(new Error("valor rejeitado: Maria-PGVALOR"), {
      name: "PostgresError",
    });
    expect(serializeError(err).message).not.toContain("PGVALOR");
  });

  it("código SQLSTATE no 9º nível da cause, com valor na mensagem externa, não vaza", () => {
    let e: Error = Object.assign(new Error("duplicate"), { code: "23505" });
    for (let i = 0; i < 8; i++) e = Object.assign(new Error("camada"), { cause: e });
    const top = Object.assign(new Error("Falha ao salvar: valor Maria-DEEPVALOR rejeitado"), {
      cause: e,
    });
    expect(serializeError(top).message).not.toContain("DEEPVALOR");
  });

  it("nome de classe de outro domínio terminado em QueryError não mostra o valor (falso positivo, seguro)", () => {
    const err = Object.assign(new Error("filtro inválido: joao@exemplo.com"), {
      name: "InvalidQueryError",
    });
    expect(serializeError(err).message).not.toContain("joao@exemplo.com");
  });
});

describe("regressão do ciclo 2 (deve seguir verde)", () => {
  it("objeto circular com e-mail e Map não vazam", () => {
    const c: Record<string, unknown> = { email: "circ3@x.com" };
    c.self = c;
    expect(JSON.stringify(redact({ c, m: new Map([["k", "map3@x.com"]]) }))).not.toMatch(
      /circ3@x\.com|map3@x\.com/,
    );
  });
});

describe("Key com quebra de linha e valor longo", () => {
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

describe("invalid input syntax (texto de banco)", () => {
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

describe("classe PostgresError e cause no 10º nível", () => {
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

describe("erro de banco por campo detail e params (caminho real do pg e do Drizzle)", () => {
  it("CPF duplicado no detail do pg, via logger, não vaza", () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((l: unknown) => {
      lines.push(String(l));
    });
    const err = Object.assign(new Error('duplicate key value violates unique constraint "patients_cpf"'), {
      name: "error",
      code: "23505",
      detail: "Key (cpf)=(123.456.789-09) already exists.",
      table: "patients",
      constraint: "patients_cpf",
    });
    createLogger().error("falha ao cadastrar", { err });
    expect(lines.join("\n")).not.toContain("123.456.789-09");
  });

  it("params do Drizzle com nome do paciente, via logger, não vaza", () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((l: unknown) => {
      lines.push(String(l));
    });
    const err = Object.assign(
      new Error('Failed query: insert into "patients" ("name") values ($1)'),
      { name: "DrizzleQueryError", params: ["Maria Silva-PARAMNAME"] },
    );
    createLogger().error("falha", { err });
    expect(lines.join("\n")).not.toContain("PARAMNAME");
  });

  it("CPF no detail do pg, via console com SDK real (Sentry Logs), não vaza", async () => {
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
    const err = Object.assign(new Error("duplicate key value violates unique constraint"), {
      name: "error",
      code: "23505",
      detail: "Key (cpf)=(987.654.321-00) already exists.",
    });
    console.error("cadastro falhou", err);
    await Sentry.flush(1000);
    const sent = JSON.stringify(envelopes);
    expect(sent).toContain("cadastro falhou");
    expect(sent).not.toContain("987.654.321-00");
  });
});

describe("texto de banco com valor (date/time, array, Key com espaço, cartão com dois-pontos)", () => {
  it("date/time fora do intervalo não vaza a data de nascimento", () => {
    const out = scrubString('date/time field value out of range: "1990-02-31"');
    expect(out).not.toContain("1990-02-31");
    expect(out).toContain("out of range");
  });

  it("array mal formado com valor não vaza o valor", () => {
    expect(scrubString('malformed array literal: "Maria-MALVAL"')).not.toContain("MALVAL");
  });

  it("outro 'invalid ... value' com valor não vaza", () => {
    expect(scrubString('invalid boolean value: "Maria-BOOLVAL"')).not.toContain("BOOLVAL");
  });

  it("Key com espaço ao redor do '=' é redigido", () => {
    expect(scrubString("Key (nome) = (Maria-ESPVAL) already exists.")).not.toContain("ESPVAL");
  });

  it("cartão com ':' é redigido; hora e data com hora não", () => {
    expect(scrubString("cartão 4111:1111:1111:1111")).not.toContain("4111");
    expect(scrubString("às 14:30:45")).toBe("às 14:30:45");
    expect(scrubString("09/12/2026 14:30:45")).toBe("09/12/2026 14:30:45");
  });

  it("'out of range' sem valor (erro comum) não vira erro de banco", () => {
    expect(serializeError(new Error("index out of range")).message).toBe("index out of range");
  });
});

describe("pg sem hint", () => {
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

  it("mensagem em inglês do banco sem code é reconhecida", () => {
    const err = new Error('Key (nome)=(Maria Silva) already exists.');
    expect(serializeError(err).message).not.toContain("Maria Silva");
  });

  // Achado: mensagem localizada ou "invalid input syntax" não tem padrão em DB_MESSAGE_PATTERNS.
  // Um erro sem code (ex.: new Error(pgErr.message) num wrapper) com o nome do paciente vaza.
  it("mensagem de banco em português, sem code, não vaza o valor", () => {
    createLogger().error("falha", { err: new Error('Chave (nome)=(Maria Silva) já existe.') });
    expect(lines.join("\n")).not.toContain("Maria Silva");
  });

  it("valor em 'invalid input syntax' sem code não vaza", () => {
    createLogger().error("falha", {
      err: new Error('invalid input syntax for type integer: "Maria Silva"'),
    });
    expect(lines.join("\n")).not.toContain("Maria Silva");
  });
});
