import { beforeAll, describe, expect, it, vi } from "vitest";

// better-auth 1.7 liga o rate limit só quando isProduction é verdadeiro.
// Este arquivo força NODE_ENV=production antes de importar o auth e confere o 429 real.
// Não toca em banco: o pedido de login é barrado pelo limite antes de consultar o banco.
describe("better-auth rate limit (NODE_ENV=production)", () => {
  let handler: (req: Request) => Promise<Response>;

  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(40));
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    vi.stubEnv("DATABASE_URL", "postgres://u:p@127.0.0.1:1/none");
    const { auth } = await import("@/lib/auth");
    handler = (req) => auth.handler(req);
  });

  it("login repetido do mesmo IP recebe 429 após o limite", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await handler(
        new Request("http://localhost:3000/api/auth/sign-in/email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
            "x-forwarded-for": "203.0.113.7",
          },
          body: JSON.stringify({ email: "naoexiste@example.test", password: "errada-errada-1" }),
        }),
      );
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });
});
