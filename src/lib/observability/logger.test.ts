import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "@/lib/observability/logger";
import { redact, REDACTED } from "@/lib/observability/redact";

type Spy = { mock: { calls: unknown[][] } };

function lines(spy: Spy) {
  return spy.mock.calls.map((c) => JSON.parse(String(c[0])));
}

describe("logger", () => {
  let log: ReturnType<typeof vi.spyOn>;
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("emite uma linha JSON por evento com os campos padrão", () => {
    const logger = createLogger();
    logger.info("hello", {
      requestId: "r1",
      traceId: "t1",
      route: "/api/x",
      userId: "u1",
      durationMs: 12,
    });
    expect(log).toHaveBeenCalledTimes(1);
    const [entry] = lines(log);
    expect(entry).toMatchObject({
      level: "info",
      msg: "hello",
      requestId: "r1",
      traceId: "t1",
      route: "/api/x",
      userId: "u1",
      durationMs: 12,
    });
    expect(new Date(entry.ts).toISOString()).toBe(entry.ts);
    expect(String(log.mock.calls[0][0])).not.toContain("\n");
  });

  it("usa console.warn e console.error para warn e error", () => {
    const logger = createLogger();
    logger.warn("w");
    logger.error("e");
    expect(lines(warn)[0].level).toBe("warn");
    expect(lines(error)[0].level).toBe("error");
  });

  it("serializa err com name, message e stack", () => {
    createLogger().error("boom", { err: new TypeError("falhou") });
    const [entry] = lines(error);
    expect(entry.err.name).toBe("TypeError");
    expect(entry.err.message).toBe("falhou");
    expect(entry.err.stack).toContain("TypeError");
  });

  it("aceita err que não é Error", () => {
    createLogger().error("boom", { err: "texto" });
    expect(lines(error)[0].err).toEqual({ name: "NonError", message: "texto" });
  });

  it("troca chaves sensíveis por [redacted], aninhadas e sem diferenciar maiúsculas", () => {
    createLogger().info("x", {
      Email: "a@b.com",
      record: { Phone: "1", nested: [{ CPF: "123", ok: "sim" }] },
      headers: { Authorization: "Bearer abc", cookie: "s=1" },
      access_token: "t",
      cardNumber: "4111",
    });
    const [entry] = lines(log);
    expect(entry.Email).toBe(REDACTED);
    expect(entry.record.Phone).toBe(REDACTED);
    expect(entry.record.nested[0]).toEqual({ CPF: REDACTED, ok: "sim" });
    expect(entry.headers).toBe(REDACTED);
    expect(entry.access_token).toBe(REDACTED);
    expect(entry.cardNumber).toBe(REDACTED);
    expect(JSON.stringify(entry)).not.toContain("a@b.com");
  });

  it("aplica regex de PII em msg e em strings, mas preserva ids", () => {
    const requestId = "gru1::iad1::12345678901-98765432101";
    createLogger().info("ligar para (11) 98765-4321", { requestId, note: "cpf 123.456.789-09" });
    const [entry] = lines(log);
    expect(entry.msg).toBe(`ligar para ${REDACTED}`);
    expect(entry.note).toBe(`cpf ${REDACTED}`);
    expect(entry.requestId).toBe(requestId);
  });

  it("userId, requestId e traceId também passam pelos regex de valor", () => {
    createLogger().info("x", {
      userId: "joao@exemplo.com",
      requestId: "req-maria@exemplo.com",
      traceId: "Bearer abc.def",
    });
    const [entry] = lines(log);
    expect(entry.userId).toBe(REDACTED);
    expect(entry.requestId).toBe(REDACTED);
    expect(entry.traceId).toBe(REDACTED);
  });

  it("x-vercel-id real (com timestamp de 13 dígitos) não é estragado", () => {
    const requestId = "gru1::iad1::vtb7h-1733764000000-8f5d0a4e3b21";
    createLogger().info("x", { requestId, traceId: "4bf92f3577b34da6a3ce929d0e0e4736" });
    const [entry] = lines(log);
    expect(entry.requestId).toBe(requestId);
    expect(entry.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
  });

  it("erro de banco no err vira tipo + code, sem valores nem na stack", () => {
    const err = Object.assign(new Error("Key (email)=(a@b.com) already exists"), {
      code: "23505",
    });
    createLogger().error("db", { err });
    const [entry] = lines(error);
    expect(entry.err.message).toBe("Error: 23505");
    expect(JSON.stringify(entry)).not.toContain("a@b.com");
  });

  it("não deixa o contexto sobrescrever ts, level e msg", () => {
    createLogger().info("real", { level: "error", msg: "fake", ts: "x" });
    const [entry] = lines(log);
    expect(entry.level).toBe("info");
    expect(entry.msg).toBe("real");
    expect(entry.ts).not.toBe("x");
  });

  it("suporta referência circular, bigint e Date", () => {
    const a: Record<string, unknown> = { n: BigInt(5), d: new Date(0) };
    a.self = a;
    createLogger().info("x", { a });
    const [entry] = lines(log);
    expect(entry.a.n).toBe("5");
    expect(entry.a.d).toBe("1970-01-01T00:00:00.000Z");
    expect(entry.a.self).toBe("[circular]");
  });

  it("nunca lança, mesmo com valor impossível de serializar", () => {
    const bad = {
      get boom() {
        throw new Error("x");
      },
    };
    expect(() => createLogger().info("x", { bad })).not.toThrow();
  });

  it("nível mínimo: info em produção, debug fora dela", () => {
    vi.stubEnv("NODE_ENV", "production");
    const prod = createLogger();
    prod.debug("d");
    prod.info("i");
    expect(log).toHaveBeenCalledTimes(1);

    vi.stubEnv("NODE_ENV", "development");
    createLogger().debug("d");
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("child herda o contexto base e permite sobrescrever", () => {
    const child = createLogger({ requestId: "r1" }).child({ route: "/a" });
    child.info("x", { userId: "u" });
    expect(lines(log)[0]).toMatchObject({ requestId: "r1", route: "/a", userId: "u" });
  });
});

describe("redact", () => {
  it("é reutilizável para o beforeSend do Sentry", () => {
    expect(redact({ password: "p", ok: 1 })).toEqual({ password: REDACTED, ok: 1 });
  });
});
