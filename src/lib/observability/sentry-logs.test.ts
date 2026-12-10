import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "@/lib/observability/logger";
import { getSentryOptions, SENTRY_LOG_LEVELS } from "@/lib/observability/sentry-shared";

const EU_DSN = "https://abc123@o123.ingest.de.sentry.io/456";

type Envelope = [unknown, [{ type: string }, { items?: { message?: string; level?: string }[] }][]];

/** Sentry real (sem rede): transporte falso que guarda os envelopes. */
function initWithFakeTransport() {
  const envelopes: Envelope[] = [];
  const options = getSentryOptions(EU_DSN, "production")!;
  Sentry.init({
    ...options,
    tracesSampleRate: 0,
    defaultIntegrations: false,
    integrations: [Sentry.consoleLoggingIntegration({ levels: [...SENTRY_LOG_LEVELS] })],
    transport: () => ({
      send: async (envelope: unknown) => {
        envelopes.push(envelope as Envelope);
        return {};
      },
      flush: async () => true,
    }),
  });
  return envelopes;
}

function sentLogs(envelopes: Envelope[]) {
  return envelopes.flatMap(([, items]) =>
    items.filter(([h]) => h.type === "log").flatMap(([, payload]) => payload.items ?? []),
  );
}

describe("logger → Sentry Logs", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(async () => {
    await Sentry.close();
    vi.restoreAllMocks();
  });

  it("só warn e error vão ao Sentry Logs", () => {
    expect(SENTRY_LOG_LEVELS).toEqual(["warn", "error"]);
  });

  it("info não vai; warn e error vão, já limpos pelo scrubLog", async () => {
    const envelopes = initWithFakeTransport();
    const logger = createLogger();
    logger.info("só console joao@exemplo.com");
    logger.warn("atenção maria@exemplo.com", { route: "/x" });
    logger.error("falhou", { err: new Error("boom 123.456.789-09") });
    await Sentry.flush(1000);

    const logs = sentLogs(envelopes);
    const text = JSON.stringify(logs);
    expect(logs.length).toBe(2);
    expect(text).toContain("atenção");
    expect(text).toContain("falhou");
    expect(text).not.toContain("só console");
    expect(text).not.toContain("maria@exemplo.com");
    expect(text).not.toContain("123.456.789-09");
  });
});
