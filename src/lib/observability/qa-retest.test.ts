import type { Event } from "@sentry/nextjs";
import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "./logger";
import { isBlockedKey, redact, scrubString, scrubUrl, serializeError } from "./redact";
import { getSentryOptions, scrubEvent, SENTRY_LOG_LEVELS } from "./sentry-shared";

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("retest: path com decode", () => {
  it("percent-encoding simples no path é redigido", () => {
    expect(scrubUrl("https://app.exemplo.com/pacientes/joao%40exemplo.com")).toBe(
      "https://app.exemplo.com/pacientes/:redacted",
    );
  });

  // Achado: decodeURIComponent é uma passada só. Dupla codificação (%2540 = %40 = @) passa.
  it("dupla codificação no path não vaza", () => {
    expect(scrubUrl("https://app.exemplo.com/pacientes/joao%2540exemplo.com")).not.toContain("joao");
  });

  // Achado: um "%" solto no segmento faz decodeURIComponent lançar e o segmento volta cru,
  // sem decodificar, então "%40" passa.
  it("% solto no mesmo segmento não desliga a decodificação", () => {
    expect(scrubUrl("https://app.exemplo.com/pacientes/joao%40exemplo.com%")).not.toContain("joao");
  });
});

describe("retest: corte antes dos regex", () => {
  it("1 MB de texto sai em tempo baixo e sem o e-mail do fim", () => {
    const big = "x".repeat(1_000_000) + " joao@exemplo.com";
    const t = performance.now();
    const out = scrubString(big);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(out).not.toContain("joao@");
  });

  // Achado: o corte em 8192 chars cai no meio do e-mail e deixa "joao@ex" (nome inteiro exposto).
  it("e-mail cortado pelo limite não deixa o nome e o início do domínio", () => {
    const out = scrubString("x".repeat(8185) + "joao@exemplo.com");
    expect(out).not.toContain("joao@");
  });
});

describe("retest: telefone e Bearer", () => {
  it.each(["11 98765 4321", "(11) 98765-4321", "+55 11 98765 4321", "(11) 3333-4444"])(
    "formato %s é redigido",
    (phone) => {
      expect(scrubString(`fone ${phone}`)).not.toMatch(/\d{4}[-\s]?\d{4}/);
    },
  );

  // Achado: o 9 solto seguido de espaço (formato "(11) 9 8765-4321") e separador ponto passam.
  it.each(["(11) 9 8765-4321", "11 9 8765 4321", "11.98765.4321"])(
    "formato %s é redigido",
    (phone) => {
      expect(scrubString(`fone ${phone}`)).not.toMatch(/\d{4}/);
    },
  );

  it.each(["Bearer abc", "bearer abc", "BEARER abc", "Bearer\tabc", "Bearer abc+/=="])(
    "%s é redigido",
    (token) => {
      expect(scrubString(token)).not.toContain("abc");
    },
  );
});

describe("retest: pg sem hint", () => {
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

describe("retest: listas e tags", () => {
  it("lista B: paciente, cliente, patient e customer são bloqueados por igualdade", () => {
    for (const k of ["paciente", "Cliente", "patient", "CUSTOMER"]) expect(isBlockedKey(k), k).toBe(true);
  });

  it("lista A: clientip, remoteip e userip são bloqueados", () => {
    for (const k of ["clientIp", "remote_ip", "user-ip"]) expect(isBlockedKey(k), k).toBe(true);
  });

  it("falsos positivos: description, recipient e os.name em tags continuam", () => {
    expect(isBlockedKey("description")).toBe(false);
    expect(isBlockedKey("recipient")).toBe(false);
    const ev = scrubEvent({ tags: { "os.name": "macOS", "browser.name": "Chrome" } } as unknown as Event);
    expect(ev?.tags).toEqual({ "os.name": "macOS", "browser.name": "Chrome" });
  });
});

describe("retest: orçamento de nós", () => {
  it("grafo com referências compartilhadas termina rápido (k=8, profundidade 8)", () => {
    let n: Record<string, unknown> = { v: "joao@exemplo.com" };
    for (let i = 0; i < 8; i++) {
      const cur = n;
      n = Object.fromEntries(Array.from({ length: 8 }, (_, j) => [`k${j}`, cur]));
    }
    const t = performance.now();
    const out = JSON.stringify(redact({ x: n }));
    expect(performance.now() - t).toBeLessThan(2000);
    expect(out).not.toContain("joao@exemplo.com");
  });
});

describe("retest: opções de sample e logs", () => {
  it("tracesSampleRate: 0.05 em produção, 1.0 fora", () => {
    expect(getSentryOptions(EU_DSN, "production")?.tracesSampleRate).toBe(0.05);
    expect(getSentryOptions(EU_DSN, "development")?.tracesSampleRate).toBe(1.0);
  });

  it("só warn e error entram em SENTRY_LOG_LEVELS", () => {
    expect([...SENTRY_LOG_LEVELS]).toEqual(["warn", "error"]);
  });
});

describe("retest: argumentos do console no Sentry Logs (SDK real, transporte falso)", () => {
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

describe("retest: logger com userId", () => {
  it("userId com e-mail é redigido no log", () => {
    createLogger().info("acesso", { userId: "joao@exemplo.com" });
    expect(lines.join("\n")).not.toContain("joao@exemplo.com");
  });

  it("serializeError sem code e sem hint não expõe o cause", () => {
    const err = new Error("falhou", { cause: new Error("Key (email)=(a@b.com) already exists.") });
    expect(JSON.stringify(serializeError(err))).not.toContain("a@b.com");
  });
});
