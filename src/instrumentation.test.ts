import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { init } = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({
  init,
  captureRequestError: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
  consoleLoggingIntegration: vi.fn(() => ({ name: "ConsoleLogs" })),
}));

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

describe("init condicional do Sentry", () => {
  beforeEach(() => {
    vi.resetModules();
    init.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("server: sem SENTRY_DSN não chama Sentry.init", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    await import("../sentry.server.config");
    expect(init).not.toHaveBeenCalled();
  });

  it("edge: sem SENTRY_DSN não chama Sentry.init", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    await import("../sentry.edge.config");
    expect(init).not.toHaveBeenCalled();
  });

  it("server: com DSN da UE chama Sentry.init com privacidade explícita", async () => {
    vi.stubEnv("SENTRY_DSN", EU_DSN);
    await import("../sentry.server.config");
    expect(init).toHaveBeenCalledTimes(1);
    const opts = init.mock.calls[0]![0];
    expect(opts.dsn).toBe(EU_DSN);
    expect(opts.dataCollection.userInfo).toBe(false);
  });

  it("client: sem NEXT_PUBLIC_SENTRY_DSN não chama Sentry.init", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    await import("@/instrumentation-client");
    expect(init).not.toHaveBeenCalled();
  });

  it("register() importa a config do runtime certo", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("SENTRY_DSN", EU_DSN);
    const { register } = await import("@/instrumentation");
    await register();
    expect(init).toHaveBeenCalledTimes(1);
  });

  it("exporta onRequestError do Sentry", async () => {
    const mod = await import("@/instrumentation");
    expect(mod.onRequestError).toBeTypeOf("function");
  });
});
