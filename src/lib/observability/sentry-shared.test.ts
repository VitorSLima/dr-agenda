import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { REDACTED } from "@/lib/observability/redact";
import {
  getSentryOptions,
  scrubBreadcrumb,
  scrubEvent,
  scrubLog,
  scrubSpan,
} from "@/lib/observability/sentry-shared";

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

const SENSITIVE = [
  "maria@exemplo.com",
  "123.456.789-09",
  "(11) 98765-4321",
  "Bearer abc.def-123",
  "sessao-secreta",
  "corpo-secreto",
  "query-secreta",
  "joao@x.com",
];

function dirtyEvent(): ErrorEvent {
  return {
    type: undefined,
    message: "falha para maria@exemplo.com cpf 123.456.789-09",
    transaction: "GET /pacientes/123.456.789-09",
    user: { id: "u1", email: "maria@exemplo.com", username: "maria", ip_address: "1.2.3.4" },
    request: {
      url: "https://app.com/pacientes?email=joao@x.com&q=query-secreta#h",
      method: "POST",
      cookies: { session: "sessao-secreta" },
      data: { nota: "corpo-secreto" },
      query_string: "email=joao@x.com&q=query-secreta",
      headers: {
        cookie: "session=sessao-secreta",
        authorization: "Bearer abc.def-123",
        "user-agent": "Mozilla",
        "x-request-id": "r1",
      },
    },
    extra: { phone: "(11) 98765-4321", note: "ligar (11) 98765-4321", nested: { token: "x" } },
    tags: { email: "maria@exemplo.com", route: "/a" },
    contexts: { patient: { cpf: "123.456.789-09" }, os: { name: "macOS" } },
    exception: {
      values: [{ type: "Error", value: "boom maria@exemplo.com", stacktrace: { frames: [] } }],
    },
    breadcrumbs: [
      { category: "fetch", message: "GET maria@exemplo.com", data: { url: "/x?q=query-secreta", email: "a@b.com" } },
    ],
  } as unknown as ErrorEvent;
}

describe("scrubEvent", () => {
  it("nenhum dado sensível sai (e-mail, CPF, telefone, Bearer, cookie, corpo, query)", () => {
    const out = scrubEvent(dirtyEvent());
    expect(out).not.toBeNull();
    const json = JSON.stringify(out);
    for (const s of SENSITIVE) expect(json, s).not.toContain(s);
  });

  it("mantém só o id do usuário e os headers da allowlist", () => {
    const out = scrubEvent(dirtyEvent())!;
    expect(out.user).toEqual({ id: "u1" });
    expect(out.request?.headers).toEqual({ "user-agent": "Mozilla", "x-request-id": "r1" });
    expect(out.request?.cookies).toBeUndefined();
    expect(out.request?.data).toBeUndefined();
    expect(out.request?.query_string).toBeUndefined();
    expect(out.request?.url).toBe("https://app.com/pacientes");
  });

  it("preserva contexto técnico útil (os.name, tags não sensíveis)", () => {
    const out = scrubEvent(dirtyEvent())!;
    expect(out.contexts?.os).toEqual({ name: "macOS" });
    expect(out.tags?.route).toBe("/a");
    expect(out.tags?.email).toBe(REDACTED);
  });

  it("erro de banco vira tipo: code a partir do hint", () => {
    const original = Object.assign(new Error("Key (email)=(a@b.com) exists"), { code: "23505" });
    const event = {
      exception: { values: [{ type: "error", value: "Key (email)=(a@b.com) exists" }] },
    } as unknown as ErrorEvent;
    const out = scrubEvent(event, { originalException: original })!;
    expect(out.exception?.values?.[0]?.value).toBe("error: 23505");
  });

  it("Failed query do drizzle não vaza a query", () => {
    const event = {
      exception: { values: [{ type: "Error", value: "Failed query: select ... params: a@b.com" }] },
    } as unknown as ErrorEvent;
    expect(scrubEvent(event)!.exception?.values?.[0]?.value).toBe("Error: query-failed");
  });

  it("nunca lança: retorna null se não conseguir limpar", () => {
    const bad = {
      get message() {
        throw new Error("x");
      },
    } as unknown as ErrorEvent;
    expect(scrubEvent(bad)).toBeNull();
  });
});

describe("correções do ciclo 1 de QA", () => {
  it("erro de banco sem hint: valor vira tipo + código, sem o nome do paciente", () => {
    const event = {
      exception: {
        values: [{ type: "error", value: "Key (nome)=(Maria Silva) already exists." }],
      },
    } as unknown as ErrorEvent;
    const out = scrubEvent(event)!;
    expect(out.exception?.values?.[0]?.value).toBe("error: 23505");
    expect(JSON.stringify(out)).not.toContain("Maria");
  });

  it("tags técnicas (os.name) são preservadas e as demais seguem bloqueadas", () => {
    const out = scrubEvent({
      tags: { "os.name": "macOS", "browser.name": "Chrome", name: "Maria", email: "a@b.com" },
    } as unknown as ErrorEvent)!;
    expect(out.tags).toEqual({
      "os.name": "macOS",
      "browser.name": "Chrome",
      name: REDACTED,
      email: REDACTED,
    });
  });

  it("atributos de log e span: os.name preservado, name e email redigidos", () => {
    const out = scrubLog({
      level: "info",
      message: "x",
      attributes: { "os.name": "macOS", name: "Maria", email: "a@b.com" },
    } as never)!;
    expect(out.attributes).toEqual({ "os.name": "macOS", name: REDACTED, email: REDACTED });
  });
});

describe("correções do ciclo 2 de QA (atributos com objeto)", () => {
  it("scrubLog redige objetos e arrays aninhados nos atributos (parâmetros do console)", () => {
    const out = scrubLog({
      level: "error",
      message: "falha ao cobrar",
      attributes: {
        "sentry.message.parameter.0": { info: { email: "a@b.com", ok: "sim" } },
        lista: [{ cpf: "123.456.789-09" }, "ligar (11) 98765-4321"],
        "sentry.origin": "auto.log.console",
      },
    } as never)!;
    const json = JSON.stringify(out);
    for (const s of ["a@b.com", "123.456.789-09", "98765"]) expect(json).not.toContain(s);
    expect(out.attributes?.["sentry.message.parameter.0"]).toEqual({ info: { email: REDACTED, ok: "sim" } });
    expect(out.attributes?.["sentry.origin"]).toBe("auto.log.console");
  });

  it("atributo tipado { value, unit } continua limpando só o valor", () => {
    const out = scrubLog({
      level: "info",
      message: "x",
      attributes: { duration: { value: 12, unit: "millisecond" }, nota: { value: "a@b.com", type: "string" } },
    } as never)!;
    expect(out.attributes).toEqual({
      duration: { value: 12, unit: "millisecond" },
      nota: { value: REDACTED, type: "string" },
    });
  });

  it("scrubSpan redige objetos nos atributos", () => {
    const out = scrubSpan({
      trace_id: "t",
      span_id: "s",
      name: "x",
      start_timestamp: 0,
      status: "ok",
      is_segment: false,
      attributes: { dados: { phone: "11999999999", ok: 1 } },
    } as never);
    expect(out.attributes.dados).toEqual({ phone: REDACTED, ok: 1 });
  });

  it("evento: erro de banco em português sem hint não vaza", () => {
    const event = {
      exception: { values: [{ type: "Error", value: "Chave (nome)=(Maria Silva) já existe." }] },
    } as unknown as ErrorEvent;
    const out = scrubEvent(event)!;
    expect(out.exception?.values?.[0]?.value).toBe("Error: 23505");
  });
});

describe("scrubBreadcrumb", () => {
  it("descarta ui.click: o seletor carrega aria-label e title com nome de paciente", () => {
    expect(
      scrubBreadcrumb({
        category: "ui.click",
        message: 'button[aria-label="Editar Maria Silva"]',
      }),
    ).toBeNull();
  });
  it("descarta ui.input e console", () => {
    expect(scrubBreadcrumb({ category: "ui.input", message: "x" })).toBeNull();
    expect(scrubBreadcrumb({ category: "console", message: "x" })).toBeNull();
  });
  it("descarta Stripe, Google OAuth e WhatsApp", () => {
    for (const url of [
      "https://api.stripe.com/v1/customers",
      "https://accounts.google.com/o/oauth2/auth",
      "https://graph.facebook.com/v20/123/messages",
      "https://api.whatsapp.com/send?phone=5511999999999",
    ]) {
      expect(scrubBreadcrumb({ category: "fetch", data: { url } }), url).toBeNull();
    }
  });
  it("tira query da URL em fetch/xhr e redige dados", () => {
    const out = scrubBreadcrumb({
      category: "xhr",
      data: { url: "/api/x?email=a@b.com", token: "t", method: "GET" },
    })!;
    expect(out.data).toEqual({ url: "/api/x", token: REDACTED, method: "GET" });
  });
});

describe("scrubSpan", () => {
  it("redige atributos bloqueados e limpa URLs e strings", () => {
    const out = scrubSpan({
      trace_id: "t",
      span_id: "s",
      name: "GET /p/123.456.789-09",
      start_timestamp: 0,
      status: "ok",
      is_segment: true,
      attributes: {
        "http.request.header.cookie": "s=1",
        "url.full": "https://a.com/x?email=a@b.com",
        "url.query": "email=a@b.com",
        "db.statement": "select ... a@b.com",
        "sentry.segment.name": "GET /x",
        "http.status_code": 200,
      },
    } as never);
    const json = JSON.stringify(out);
    expect(json).not.toContain("a@b.com");
    expect(json).not.toContain("123.456.789-09");
    expect(json).not.toContain("s=1");
    expect(out.attributes["sentry.segment.name"]).toBe("GET /x");
    expect(out.attributes["http.status_code"]).toBe(200);
  });
});

describe("scrubLog", () => {
  it("limpa mensagem e atributos", () => {
    const out = scrubLog({
      level: "error",
      message: "falha maria@exemplo.com",
      attributes: { email: "a@b.com", route: "/x" },
    } as never)!;
    expect(out.message).toBe(`falha ${REDACTED}`);
    expect(out.attributes).toEqual({ email: REDACTED, route: "/x" });
  });
});

describe("getSentryOptions", () => {
  it("sem DSN retorna null (Sentry não inicia)", () => {
    expect(getSentryOptions(undefined)).toBeNull();
    expect(getSentryOptions("")).toBeNull();
  });
  it("recusa DSN fora da região UE", () => {
    expect(getSentryOptions("https://abc@o1.ingest.sentry.io/1")).toBeNull();
    expect(getSentryOptions("https://abc@o1.ingest.us.sentry.io/1")).toBeNull();
    expect(getSentryOptions("https://abc@evil.com/1")).toBeNull();
    expect(getSentryOptions("lixo")).toBeNull();
  });

  it("DSN da UE: privacidade explícita, sem Replay, sem coleta padrão", () => {
    const o = getSentryOptions(EU_DSN)!;
    expect(o.dsn).toBe(EU_DSN);
    expect(o.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: {
        request: {
          allow: ["user-agent", "content-type", "accept-language", "x-request-id", "x-vercel-id", "cf-ray"],
        },
        response: { allow: ["content-type", "x-request-id"] },
      },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    });
    expect(o.beforeSend).toBe(scrubEvent);
    expect(o.beforeBreadcrumb).toBe(scrubBreadcrumb);
    expect(o.beforeSendLog).toBe(scrubLog);
    expect(o.beforeSendSpan).toBe(scrubSpan);
    expect(o.tracePropagationTargets).toEqual([/^\//]);
    expect(o.replaysSessionSampleRate).toBe(0);
    expect(o.replaysOnErrorSampleRate).toBe(0);
    expect(o).not.toHaveProperty("sendDefaultPii");
  });

  it("tracesSampleRate: 0.05 em produção, 1.0 fora", () => {
    expect(getSentryOptions(EU_DSN, "production")!.tracesSampleRate).toBe(0.05);
    expect(getSentryOptions(EU_DSN, "development")!.tracesSampleRate).toBe(1);
  });
});
