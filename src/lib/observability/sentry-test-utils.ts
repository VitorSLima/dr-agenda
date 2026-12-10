import * as Sentry from "@sentry/nextjs";

import { getSentryOptions, SENTRY_LOG_LEVELS } from "./sentry-shared";

/**
 * Só para testes. O SDK troca console.warn/error uma única vez por processo, e essa troca se
 * perde quando o console estava espionado (vi.restoreAllMocks): os inits seguintes deixam de
 * capturar e as asserções "não vaza" passam sem testar nada. Chamar em beforeAll: instrumenta
 * um console mudo, que fica assim até o fim do arquivo. Nos testes, não use
 * `mockImplementation` em console.warn/error (isso tira a troca do SDK do caminho).
 */
export async function primeSentryConsole(): Promise<void> {
  console.warn = () => {};
  console.error = () => {};
  Sentry.init({
    ...getSentryOptions("https://abc123@o123.ingest.de.sentry.io/456", "production")!,
    defaultIntegrations: false,
    integrations: [Sentry.consoleLoggingIntegration({ levels: [...SENTRY_LOG_LEVELS] })],
    transport: () => ({ send: async () => ({}), flush: async () => true }),
  });
  await Sentry.close();
}
