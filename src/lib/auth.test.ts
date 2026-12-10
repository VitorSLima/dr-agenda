import { beforeAll, describe, expect, it, vi } from "vitest";

import * as schema from "@/db/schema";

// Regressao da atualizacao do better-auth 1.7: com `usePlural: true` + `modelName`
// customizado o adapter procurava "usersTables" no schema e falhava no 1o login.
// Aqui o db e um fake que so registra em qual tabela cada insert/select cai.
const inserted: unknown[] = [];
const selected: unknown[] = [];

function chain(result: unknown[]) {
  const c: Record<string, unknown> = {};
  for (const m of ["from", "where", "limit", "orderBy", "offset", "values"]) {
    c[m] = () => c;
  }
  c.returning = async () => result;
  c.then = (resolve: (v: unknown[]) => unknown) => resolve(result);
  return c;
}

vi.mock("@/db", () => ({
  db: {
    _: { fullSchema: schema },
    query: {},
    insert: (table: unknown) => {
      inserted.push(table);
      return {
        values: (v: Record<string, unknown>) =>
          chain([{ ...v }]) as unknown as object,
      };
    },
    select: () => ({
      from: (table: unknown) => {
        selected.push(table);
        return chain([]);
      },
    }),
  },
}));

describe("auth (better-auth + drizzleAdapter)", () => {
  beforeAll(() => {
    vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(40));
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
  });

  it("resolve os modelNames customizados nas tabelas do schema (sem pluralizar)", async () => {
    const { auth } = await import("@/lib/auth");
    await auth.api
      .signUpEmail({
        body: { email: "a@example.test", password: "senha-segura-123", name: "A" },
      })
      .catch(() => undefined);

    expect(selected).toContain(schema.usersTable);
    expect(inserted).toContain(schema.usersTable);
    expect(inserted).toContain(schema.accountsTable);
  });
});
