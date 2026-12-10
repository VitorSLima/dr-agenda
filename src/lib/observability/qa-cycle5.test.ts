import * as Sentry from "@sentry/nextjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "./logger";
import { scrubString } from "./redact";
import { getSentryOptions, SENTRY_LOG_LEVELS } from "./sentry-shared";

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

afterEach(async () => {
  vi.restoreAllMocks();
  await Sentry.close();
});

describe("c5: cartão com qualquer separador do regex (fix do ciclo 5)", () => {
  it("cartão com barra não vaza", () => {
    expect(scrubString("cartão 4111/1111/1111/1111")).not.toContain("4111");
  });

  it("cartão com pontos não vaza", () => {
    expect(scrubString("cartão 4111.1111.1111.1111")).not.toContain("4111.1111");
  });

  it("13 dígitos com ponto depois (começa com 15) não vaza a exceção do epoch", () => {
    expect(scrubString("cartão 1512345678901.234")).not.toContain("1512345678901");
  });

  it("regressão: data com barra e hora não vira cartão (09/12/2026 14:30:45 fica)", () => {
    expect(scrubString("data 09/12/2026 14:30:45")).toContain("14:30:45");
  });
});

describe("c5: erro de banco por campo detail e params (caminho real do pg e do Drizzle)", () => {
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

describe("c5: pendências novas do ciclo 5 (não bloqueiam; registradas em qa.md)", () => {
  it.todo("[média] date/time fora do intervalo com data de nascimento: 'date/time field value out of range: \"1990-02-31\"' vaza a data");
  it.todo("[média/baixa] array mal formado com valor: 'malformed array literal: \"Maria-MALVAL\"' vaza o valor");
  it.todo("[baixa] Key com espaço ao redor do '=' (formato que o pg não emite) não é redigido");
  it.todo("[baixa] cartão com separador ':' (4111:1111:1111:1111) não é redigido");
});
