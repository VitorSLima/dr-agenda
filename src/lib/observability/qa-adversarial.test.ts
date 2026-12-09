import type { Event, EventHint } from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "./logger";
import { isBlockedKey, redact, scrubString, scrubUrl, serializeError } from "./redact";
import { scrubEvent } from "./sentry-shared";

const scrub = (event: object, hint?: EventHint) => scrubEvent(event as Event, hint);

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

describe("QA: chaves aninhadas e falsos positivos", () => {
  it("bloqueia chave aninhada, em maiúscula, com _ e -, dentro de arrays e objetos profundos", () => {
    const out = JSON.stringify(
      redact({
        Paciente: { "E-Mail_Principal": "a@b.com", lista: [{ CPF_titular: "123.456.789-09" }] },
        deep: { a: { b: { c: { Telefone: "11 99999-0000" } } } },
      }),
    );
    expect(out).not.toContain("a@b.com");
    expect(out).not.toContain("123.456.789-09");
    expect(out).not.toContain("99999-0000");
  });

  it("PII em profundidade acima do limite não sai (vira [max-depth])", () => {
    let node: Record<string, unknown> = { email: "fundo@exemplo.com" };
    for (let i = 0; i < 12; i++) node = { x: node };
    expect(JSON.stringify(redact(node))).not.toContain("fundo@exemplo.com");
  });

  it("falsos positivos da lista B: description e recipient não são bloqueados", () => {
    expect(isBlockedKey("description")).toBe(false);
    expect(isBlockedKey("recipient")).toBe(false);
  });

  it("objeto circular não derruba a redação", () => {
    const a: Record<string, unknown> = { nome: "Maria" };
    a.self = a;
    expect(() => redact(a)).not.toThrow();
    expect(JSON.stringify(redact(a))).not.toContain("Maria");
  });
});

describe("QA: regex de valor e URL", () => {
  it("tira e-mail, CPF, CNPJ, Bearer, JWT, chave Stripe e senha de URL numa string só", () => {
    const s =
      "mail joao@exemplo.com cpf 123.456.789-09 cnpj 12.345.678/0001-95 " +
      "Bearer abc.def-ghi jwt eyJhbGc.eyJzdWI.sig sk_live_ABC123 " +
      "postgres://usuario:senhaSecreta@db.exemplo.com/app";
    const out = scrubString(s);
    for (const secret of ["joao@", "123.456", "12.345.678", "abc.def", "eyJhbGc", "sk_live_ABC", "senhaSecreta"]) {
      expect(out).not.toContain(secret);
    }
  });

  it("URL com query, fragment e PII no path: sai só o caminho limpo", () => {
    const out = scrubUrl(
      "https://app.exemplo.com/pacientes/123.456.789-09/cpf?token=abc&x=1#email=a@b.com",
    );
    expect(out).toBe("https://app.exemplo.com/pacientes/:redacted/cpf");
  });

  // Requisito seção 3.5 e 5: PII no path, mesmo codificada, vira :redacted.
  // Hoje "joao%40exemplo.com" passa intacto, porque o regex não decodifica o path.
  it("PII codificada em percent-encoding no path não vaza", () => {
    const out = scrubUrl("https://app.exemplo.com/pacientes/joao%40exemplo.com");
    expect(out).not.toContain("joao");
    expect(out).not.toContain("%40");
  });

  it("Stripe, Google e WhatsApp são bloqueados mesmo com host em maiúscula", () => {
    const hostCase = scrub({
      breadcrumbs: [
        { category: "fetch", data: { url: "https://API.Stripe.com/v1/charges" } },
        { category: "fetch", data: { url: "https://accounts.google.com/o/oauth2/auth" } },
        { category: "fetch", data: { url: "https://graph.facebook.com/v18.0/messages" } },
        { category: "fetch", data: { url: "https://app.exemplo.com/ok" } },
      ],
    }) as { breadcrumbs: { data?: { url: string } }[] };
    const urls = hostCase.breadcrumbs.map((b) => b.data?.url);
    expect(urls).toEqual(["https://app.exemplo.com/ok"]);
  });
});

describe("QA: erros", () => {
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

describe("QA: logger", () => {
  // Contrato da seção 4: userId é só o id interno. Hoje o valor vai cru para o log,
  // então um e-mail passado por engano como userId sai inteiro (logger.ts, ids sem scrubString).
  it("userId com e-mail não vai ao log", () => {
    createLogger().info("acesso", { userId: "joao@exemplo.com" });
    expect(lines.join("\n")).not.toContain("joao@exemplo.com");
  });

  // Achado de custo: scrubString é quadrático em palavras longas sem "@" (~190 ms a 20 KB).
  it("mensagem de 20 KB gera uma linha JSON válida", () => {
    createLogger().info("x".repeat(20_000));
    expect(lines).toHaveLength(1);
    expect(() => JSON.parse(lines[0])).not.toThrow();
  });

  it("cada evento é uma linha JSON, mesmo com quebra de linha no conteúdo", () => {
    createLogger().info("linha1\nlinha2", { route: "/a\nb" });
    expect(lines).toHaveLength(1);
    expect(() => JSON.parse(lines[0])).not.toThrow();
  });
});

describe("QA: evento completo do Sentry", () => {
  it("nenhum dado sensível sai num evento com todas as fontes de vazamento", () => {
    const pgErr = Object.assign(new Error("Key (cpf)=(123.456.789-09) já existe"), {
      code: "23505",
      name: "error",
    });
    const event = {
      user: { id: "42", email: "joao@exemplo.com", username: "joao", ip_address: "10.0.0.1" },
      request: {
        url: "https://app.exemplo.com/pacientes/99?cpf=123.456.789-09#x",
        method: "POST",
        cookies: { session: "abc" },
        data: { email: "joao@exemplo.com" },
        query_string: "cpf=123.456.789-09",
        headers: { authorization: "Bearer xyz", "x-forwarded-for": "10.0.0.1", "user-agent": "ua" },
      },
      extra: { paciente: { nome: "Maria Silva", telefone: "11 99999-0000" }, lista: [{ email: "x@y.com" }] },
      tags: { requestId: "req-1" },
      message: "falha para joao@exemplo.com",
      breadcrumbs: [
        { category: "ui.input", message: "digitou cpf 123.456.789-09" },
        { category: "console", message: "log bruto" },
        { category: "fetch", data: { url: "https://api.stripe.com/v1/x?key=sk_live_ABC" } },
      ],
      exception: { values: [{ type: "error", value: "Key (cpf)=(123.456.789-09) já existe" }] },
    };
    const out = scrub(event, { originalException: pgErr }) as Record<string, unknown> | null;
    expect(out).not.toBeNull();
    const json = JSON.stringify(out);
    for (const secret of [
      "joao@exemplo.com",
      "123.456.789-09",
      "Maria Silva",
      "99999-0000",
      "x@y.com",
      "Bearer xyz",
      "10.0.0.1",
      "sk_live_ABC",
      "session",
      "abc",
    ]) {
      expect(json).not.toContain(secret);
    }
    expect((out as { user: unknown }).user).toEqual({ id: "42" });
  });

  it("objeto circular dentro do evento não lança e volta com [circular]", () => {
    const event: Record<string, unknown> = { extra: { nome: "Maria" } };
    (event.extra as Record<string, unknown>).self = event.extra;
    expect(() => scrub(event)).not.toThrow();
    expect(JSON.stringify(scrub(event))).not.toContain("Maria");
  });
});

describe("QA: DSN do Sentry", () => {
  it("aceita só host *.ingest.de.sentry.io em https", async () => {
    const { isEuDsn } = await import("./sentry-shared");
    expect(isEuDsn("https://abc@o1.ingest.de.sentry.io/1")).toBe(true);
    const recusados = [
      "https://o1.ingest.de.sentry.io.evil.com/1",
      "https://evil.com/.ingest.de.sentry.io/1",
      "https://evil.com#.ingest.de.sentry.io/1",
      "https://evilingest.de.sentry.io/1",
      "https://ingest.de.sentry.io/1",
      "http://o1.ingest.de.sentry.io/1",
      "https://o1.ingest.sentry.io/1",
      "https://o1.ingest.us.sentry.io/1",
      "não é uma URL",
      "",
    ];
    for (const dsn of recusados) expect(isEuDsn(dsn), dsn).toBe(false);
  });
});
