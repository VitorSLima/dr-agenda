import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { middleware } from "@/middleware";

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
});
