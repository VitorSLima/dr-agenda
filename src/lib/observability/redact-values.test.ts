import type { Event, EventHint } from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { scrubString, scrubUrl } from "./redact";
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

describe("regex de valor e URL", () => {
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

describe("corte em 8192 com PII na fronteira", () => {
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

describe("telefone sem falso positivo em ids, datas, valores e CNPJ", () => {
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

describe("cartão de 13 dígitos (trade-off do epoch)", () => {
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

describe("cartão com separador depois de 13 dígitos (fix do ciclo 4)", () => {
  it("16 dígitos com espaço a cada 4, começa com 15, não vaza", () => {
    const out = scrubString("cartão 1512 3456 7890 1234");
    expect(out).not.toContain("1512 3456");
    expect(out).not.toContain("7890");
  });

  it("16 dígitos com hífen após o 13º, começa com 19, não vaza", () => {
    expect(scrubString("cartão 1912345678901-234")).not.toContain("1912345678901");
  });

  it("19 dígitos com espaço após o 13º, começa com 15, não vaza", () => {
    expect(scrubString("cartão 1512345678901 2345 6789")).not.toContain("1512345678901");
  });

  it("14 dígitos com espaço após o 13º não vaza", () => {
    expect(scrubString("cartão 1512345678901 2")).not.toContain("1512345678901");
  });

  it("regressão: epoch de 13 dígitos seguido de texto continua sem redação", () => {
    expect(scrubString("ts 1512345678901 fim")).toContain("1512345678901");
  });
});

describe("cartão com separador de ponto (probe)", () => {
  // Probe: o regex de cartão só aceita espaço e hífen. Ponto (ex.: 4111.1111.1111.1111) não casa.
  it("cartão de 16 dígitos com pontos não vaza", () => {
    expect(scrubString("cartão 4111.1111.1111.1111")).not.toContain("4111.1111.1111.1111");
  });
});

describe("cartão com qualquer separador do regex (fix do ciclo 5)", () => {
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

describe("path com decode", () => {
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

describe("corte antes dos regex", () => {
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

describe("telefone e Bearer", () => {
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
