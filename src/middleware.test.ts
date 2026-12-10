import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { config, middleware } from "@/middleware";

describe("middleware", () => {
  it("devolve x-request-id no response e encaminha ao app", () => {
    const res = middleware(
      new NextRequest("http://localhost/x", {
        headers: { "x-vercel-id": "gru1::abc" },
      }),
    );
    expect(res.headers.get("x-request-id")).toBe("gru1::abc");
    expect(res.headers.get("x-middleware-request-x-request-id")).toBe("gru1::abc");
  });

  it("gera UUID sem x-vercel-id", () => {
    const res = middleware(new NextRequest("http://localhost/x"));
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  describe("matcher", () => {
    // O Next compila o matcher com path-to-regexp; aqui basta o padrão interno do grupo.
    const re = new RegExp(`^${config.matcher[0]!.replace(/^\//, "/")}$`);
    it.each(["/", "/dashboard", "/api/auth/session", "/authentication", "/api/stripe/webhook"])(
      "roda em %s",
      (path) => expect(re.test(path)).toBe(true),
    );
    it.each(["/logo.svg", "/images/hero.png", "/favicon.ico", "/_next/static/a.js", "/_next/image", "/robots.txt"])(
      "não roda em %s",
      (path) => expect(re.test(path)).toBe(false),
    );
  });
});
