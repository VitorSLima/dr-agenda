import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { scrubEvent } from "./sentry-shared";

type Frame = { filename?: string; abs_path?: string; function?: string };
const framesOf = (frames: unknown[]) => {
  const out = scrubEvent({ exception: { values: [{ type: "Error", value: "x", stacktrace: { frames } }] } } as unknown as Event) as unknown as {
    exception: { values: { stacktrace: { frames: Frame[] } }[] };
  };
  return out.exception.values[0]!.stacktrace.frames;
};

describe("frames: só query e fragmento saem; o caminho fica", () => {
  it("1. caminho com @scope (node_modules e chunk do Next) sobrevive", () => {
    const [a, b, c] = framesOf([
      { filename: "/app/node_modules/@better-auth/core/dist/x.js?v=1", abs_path: "file:///app/node_modules/@better-auth/core/dist/x.js?v=1" },
      { filename: "https://app.exemplo.com/_next/static/chunks/node_modules_@better-auth_core_abc123.js" },
      { filename: "webpack-internal:///(rsc)/./node_modules/@sentry/nextjs/build/esm/x.js", abs_path: "node_modules/.pnpm/@better-auth+core@1.7.30/x.js" },
    ]);
    expect(a).toEqual({
      filename: "/app/node_modules/@better-auth/core/dist/x.js",
      abs_path: "file:///app/node_modules/@better-auth/core/dist/x.js",
    });
    expect(b!.filename).toBe("https://app.exemplo.com/_next/static/chunks/node_modules_@better-auth_core_abc123.js");
    expect(c!.filename).toBe("webpack-internal:///(rsc)/./node_modules/@sentry/nextjs/build/esm/x.js");
    expect(c!.abs_path).toBe("node_modules/.pnpm/@better-auth+core@1.7.30/x.js");
  });

  it("2. PII na query ou no fragmento some (e-mail, token, CPF)", () => {
    const frames = framesOf([
      { filename: "https://a.com/_next/x.js?email=joao@exemplo.com&token=abc123", abs_path: "https://a.com/_next/x.js#cpf=123.456.789-09" },
      { filename: "/x.js?a=1#b=2" },
      { filename: "/x.js#frag?q=1" },
    ]);
    expect(JSON.stringify(frames)).not.toMatch(/joao|abc123|123\.456|exemplo\.com&/);
    expect(frames[0]).toEqual({ filename: "https://a.com/_next/x.js", abs_path: "https://a.com/_next/x.js" });
    expect(frames[1]!.filename).toBe("/x.js");
    expect(frames[2]!.filename).toBe("/x.js");
  });

  it("filename sem query/fragmento passa igual; valor vazio ou não string é ignorado", () => {
    const [f] = framesOf([{ filename: "app/page.tsx", abs_path: "", function: "f" }, { filename: 5 }]);
    expect(f).toEqual({ filename: "app/page.tsx", abs_path: "", function: "f" });
  });
});
