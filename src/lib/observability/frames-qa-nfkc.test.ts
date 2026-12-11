import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { scrubString } from "./redact";
import { scrubEvent } from "./sentry-shared";

// QA fix/nfkc-texto ciclo 1: e-mail codificado (%40, %2540) em texto puro tem que sair (Plano Rev. 2, item 6).
describe("texto: e-mail com %40 em texto puro (QA NFKC ciclo 1)", () => {
  it.each([
    ["%40 minúsculo", "contato joao%40exemplo.com fim", "exemplo"],
    ["%40 maiúsculo", "contato JOAO%40EXEMPLO.COM fim", "EXEMPLO"],
    ["%2540 duplo", "contato joao%2540exemplo.com fim", "exemplo"],
    ["%40 com ponto codificado", "contato joao%40exemplo%2Ecom fim", "exemplo"],
  ])("scrubString redige: %s", (_label, input, pii) => {
    expect(scrubString(input)).not.toContain(pii);
  });

  it.each([
    ["%40 em mensagem de evento", "contato joao%40exemplo.com fim", "exemplo"],
  ])("evento redige: %s", (_label, input, pii) => {
    const out = scrubEvent({ message: input } as unknown as Event) as unknown as { message: string };
    expect(out.message).not.toContain(pii);
  });
});
