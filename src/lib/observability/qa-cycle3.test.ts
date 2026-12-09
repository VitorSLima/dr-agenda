import * as Sentry from "@sentry/nextjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "./logger";
import { redact, scrubString, serializeError } from "./redact";
import { getSentryOptions, SENTRY_LOG_LEVELS } from "./sentry-shared";

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("c3: cartão de 13 dígitos (trade-off do epoch)", () => {
  it("Visa de 13 dígitos sem separador (começa com 4) é redigido", () => {
    expect(scrubString("cartão 4222222222222")).not.toContain("4222222222222");
  });

  it("cartão de 16 dígitos sem separador que começa com 15 é redigido", () => {
    expect(scrubString("cartão 1512345678901234")).not.toContain("1512345678901234");
  });

  it("cartão de 19 dígitos que começa com 19 é redigido", () => {
    expect(scrubString("cartão 1912345678901234567")).not.toContain("1912345678901234567");
  });

  // Hipótese: a exceção do epoch só olha 13 dígitos exatos (\b). Um cartão de 16 dígitos
  // com um espaço logo após o 13º dígito ainda tem os 13 primeiros casando a exceção.
  it("cartão de 16 dígitos com espaço após o 13º dígito (começa com 15) não vaza", () => {
    expect(scrubString("cartão 1512345678901 234")).not.toContain("1512345678901");
  });

  it("cartão de 16 dígitos com hífen após o 13º dígito (começa com 19) não vaza", () => {
    expect(scrubString("cartão 1912345678901-2345")).not.toContain("1912345678901");
  });
});

describe("c3: texto de banco em strings soltas", () => {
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

describe("c3: erro de banco sem code, no logger e no console (SDK real)", () => {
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
      vi.spyOn(console, "error").mockImplementation(() => {});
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

describe("c3: classe de erro e profundidade da cause (pendências)", () => {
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

describe("c3: regressão do ciclo 2 (deve seguir verde)", () => {
  it("objeto circular com e-mail e Map não vazam", () => {
    const c: Record<string, unknown> = { email: "circ3@x.com" };
    c.self = c;
    expect(JSON.stringify(redact({ c, m: new Map([["k", "map3@x.com"]]) }))).not.toMatch(
      /circ3@x\.com|map3@x\.com/,
    );
  });
});
