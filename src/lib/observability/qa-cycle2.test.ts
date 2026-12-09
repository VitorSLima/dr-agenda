import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { redact, scrubString, serializeError } from "./redact";
import { getSentryOptions, SENTRY_LOG_LEVELS } from "./sentry-shared";

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

beforeEach(() => {
  const capture = () => {};
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("c2: parâmetros circulares, arrays, chaves e Map", () => {
  it("objeto circular com e-mail não vaza", () => {
    const c: Record<string, unknown> = { email: "circ@x.com" };
    c.self = c;
    expect(JSON.stringify(redact({ c }))).not.toContain("circ@x.com");
  });

  it("array com e-mail, inclusive aninhado, não vaza", () => {
    expect(JSON.stringify(redact(["arr@x.com", { a: ["deep@x.com"] }]))).not.toContain("@x.com");
  });

  it("e-mail usado como chave de objeto não vaza", () => {
    expect(JSON.stringify(redact({ "chave@x.com": 1 }))).not.toContain("chave@x.com");
  });

  it("getter que lança não derruba o log e o e-mail vizinho sai redigido", () => {
    const o = {
      get boom(): string {
        throw new Error("x");
      },
      email: "get@x.com",
    };
    expect(() => JSON.stringify(redact(o))).not.toThrow();
    expect(JSON.stringify(redact(o))).not.toContain("get@x.com");
  });

  it("Map e Set com e-mail não vazam", () => {
    const out = JSON.stringify(
      redact({ m: new Map([["k", "map@x.com"]]), s: new Set(["set@x.com"]) }),
    );
    expect(out).not.toContain("map@x.com");
    expect(out).not.toContain("set@x.com");
  });

  it("e-mail dentro de cause de erro não vaza", () => {
    const err = Object.assign(new Error("falha geral"), { cause: new Error("cause@x.com") });
    expect(JSON.stringify(redact({ err }))).not.toContain("cause@x.com");
  });
});

describe("c2: corte em 8192 com PII na fronteira", () => {
  it("e-mail, telefone e CPF em qualquer posição perto do limite não vazam", () => {
    const pieces = [
      { label: "e-mail", pii: "joao@exemplo.com", sentinel: "joao" },
      { label: "telefone", pii: "11 98765-4321", sentinel: "98765" },
      { label: "telefone com ponto", pii: "11.98765.4321", sentinel: "98765" },
      { label: "CPF", pii: "123.456.789-09", sentinel: "456.789" },
    ];
    const fails: string[] = [];
    for (let k = 8180; k <= 8200; k++) {
      for (const { label, pii, sentinel } of pieces) {
        for (const sep of [" ", ""]) {
          const out = scrubString(`${"x".repeat(k)}${sep}${pii}`);
          if (out.includes(sentinel)) fails.push(`${label} sep="${sep}" k=${k}`);
        }
      }
    }
    expect(fails).toEqual([]);
  });

  it("cartão cortado na fronteira não deixa 12 dígitos do início", () => {
    const fails: number[] = [];
    for (let k = 8180; k <= 8200; k++) {
      const out = scrubString(`${"x".repeat(k)} 4111 1111 1111 1111`);
      if (out.includes("4111 1111 1111")) fails.push(k);
    }
    expect(fails).toEqual([]);
  });
});

describe("c2: telefone sem falso positivo em ids, datas, valores e CNPJ", () => {
  it.each([
    "req-1234-5678-9012",
    "2026-12-09T10:30:00.000Z",
    "1733789012345",
    "550e8400-e29b-41d4-a716-446655440000",
    "09/12/2026 14:30:45",
    "R$ 1.234.567,89",
    "versão 2026.12.09.1234",
  ])("%s fica igual", (s) => {
    expect(scrubString(s), s).toBe(s);
  });

  it("CNPJ com e sem pontuação é redigido (verdadeiro positivo)", () => {
    expect(scrubString("CNPJ 12.345.678/0001-95")).not.toContain("0001-95");
    expect(scrubString("CNPJ 12345678000195")).not.toContain("12345678000195");
  });
});

describe("c2: erro de banco por classe ou propriedades", () => {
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

describe("c2: console com objetos no Sentry Logs (SDK real, transporte falso)", () => {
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

  // Um único init: cada caso tem um sentinela único; a asserção lista quais vazaram.
  it("objeto, array, circular, Map, chave e Error com valor no console não vazam", async () => {
    const envelopes = initWithFakeTransport();
    const circ: Record<string, unknown> = { email: "circ-sdk@x.com" };
    circ.self = circ;
    console.error("caso objeto", { info: { deep: { email: "obj-sdk@x.com" } } });
    console.warn("caso array", ["arr-sdk@x.com"]);
    console.error("caso circular", circ);
    console.error("caso map", new Map([["k", "map-sdk@x.com"]]));
    console.warn("caso chave", { "key-sdk@x.com": 1 });
    console.error("caso erro", new Error("Chave (nome)=(Maria-Sdk) já existe."));
    await Sentry.flush(1000);
    const sent = JSON.stringify(envelopes);
    const sentinels = ["obj-sdk@x.com", "arr-sdk@x.com", "circ-sdk@x.com", "map-sdk@x.com", "key-sdk@x.com", "Maria-Sdk"];
    expect(sentinels.filter((s) => sent.includes(s))).toEqual([]);
  });
});
