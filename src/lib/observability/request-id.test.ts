import { describe, expect, it } from "vitest";

import { getRequestId, REQUEST_ID_HEADER } from "@/lib/observability/request-id";

describe("getRequestId", () => {
  it("usa x-vercel-id quando existe", () => {
    const h = new Headers({ "x-vercel-id": "gru1::iad1::abc-123" });
    expect(getRequestId(h)).toBe("gru1::iad1::abc-123");
  });

  it("gera um UUID quando não há x-vercel-id", () => {
    expect(getRequestId(new Headers())).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("ignora x-vercel-id vazio, longo demais ou com caracteres estranhos", () => {
    for (const v of ["", "a".repeat(200), 'x"\n{"level":"error"}']) {
      const h = new Headers();
      h.set("x-vercel-id", v.replace(/\n/g, ""));
      expect(getRequestId(h)).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it("expõe o nome do header de resposta", () => {
    expect(REQUEST_ID_HEADER).toBe("x-request-id");
  });
});
