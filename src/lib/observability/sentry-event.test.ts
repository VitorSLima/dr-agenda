import type { Event, EventHint } from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { scrubEvent } from "./sentry-shared";

const scrub = (event: object, hint?: EventHint) => scrubEvent(event as Event, hint);

beforeEach(() => {
  const capture = () => {};
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});

afterEach(async () => {
  vi.restoreAllMocks();
});

describe("evento completo do Sentry", () => {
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

describe("DSN do Sentry", () => {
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
