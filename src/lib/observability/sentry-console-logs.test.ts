import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { getSentryOptions, SENTRY_LOG_LEVELS } from "./sentry-shared";
import { primeSentryConsole } from "./sentry-test-utils";

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

beforeAll(primeSentryConsole);

afterEach(async () => {
  vi.restoreAllMocks();
  await Sentry.close();
});

describe("console com objetos no Sentry Logs (SDK real, transporte falso)", () => {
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

describe("argumentos do console no Sentry Logs (SDK real, transporte falso)", () => {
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

  // Achado: o SDK põe o objeto cru em atributos (sentry.message.parameter.N, ou as chaves do
  // primeiro argumento); scrubAttributeValue não redige objeto, então o e-mail aninhado sai.
  // Um único init: dois inits no mesmo arquivo deixam estado global e escondem o caso.
  it("objetos passados a console.error/warn não vazam e-mail aninhado", async () => {
    const envelopes = initWithFakeTransport();
    console.error("falha ao cobrar", { info: { email: "a@b.com" } });
    console.warn({ info: { email: "c@d.com" } });
    await Sentry.flush(1000);
    const sent = JSON.stringify(envelopes);
    const leaks = ["a@b.com", "c@d.com"].filter((s) => sent.includes(s));
    expect(leaks).toEqual([]);
  });
});

describe("opções de sample e logs", () => {
  it("tracesSampleRate: 0.05 em produção, 1.0 fora", () => {
    expect(getSentryOptions(EU_DSN, "production")?.tracesSampleRate).toBe(0.05);
    expect(getSentryOptions(EU_DSN, "development")?.tracesSampleRate).toBe(1.0);
  });

  it("só warn e error entram em SENTRY_LOG_LEVELS", () => {
    expect([...SENTRY_LOG_LEVELS]).toEqual(["warn", "error"]);
  });
});
