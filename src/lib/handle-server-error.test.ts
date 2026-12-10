import { beforeEach, describe, expect, it, vi } from "vitest";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureException }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-request-id": "req-1" }),
}));

import { DEFAULT_SERVER_ERROR_MESSAGE } from "next-safe-action";

import { handleServerError } from "@/lib/handle-server-error";

describe("handleServerError", () => {
  let errorLog: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    captureException.mockClear();
    errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("devolve mensagem genérica, sem vazar a interna", async () => {
    const out = await handleServerError(new Error("segredo interno a@b.com"));
    expect(out).toBe(DEFAULT_SERVER_ERROR_MESSAGE);
    expect(out).not.toContain("segredo");
  });

  it("loga uma linha JSON com requestId e sem PII na mensagem", async () => {
    await handleServerError(new Error("boom a@b.com"));
    const line = String(errorLog.mock.calls[0]![0]);
    const entry = JSON.parse(line);
    expect(entry).toMatchObject({ level: "error", requestId: "req-1" });
    expect(entry.err.message).toBe("boom [redacted]");
    expect(line).not.toContain("a@b.com");
  });

  it.each(["Unauthorized", "Clinic not found"])(
    "'%s' é erro esperado: só log warn, sem captureException",
    async (message) => {
      const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
      const out = await handleServerError(new Error(message));
      expect(out).toBe(DEFAULT_SERVER_ERROR_MESSAGE);
      expect(captureException).not.toHaveBeenCalled();
      expect(errorLog).not.toHaveBeenCalled();
      expect(JSON.parse(String(warnLog.mock.calls[0]![0]))).toMatchObject({
        level: "warn",
        requestId: "req-1",
      });
    },
  );

  it("captura no Sentry com o requestId como tag", async () => {
    const err = new Error("boom");
    await handleServerError(err);
    expect(captureException).toHaveBeenCalledWith(err, { tags: { requestId: "req-1" } });
  });
});
