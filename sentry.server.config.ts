import * as Sentry from "@sentry/nextjs";

import { getSentryOptions, SENTRY_LOG_LEVELS } from "@/lib/observability/sentry-shared";

// Sem SENTRY_DSN (ou com DSN fora da UE) o Sentry não inicia e nada sai para a rede.
const options = getSentryOptions(process.env.SENTRY_DSN);

if (options) {
  Sentry.init({
    ...options,
    // warn e error do logger vão ao Sentry Logs (passam por scrubLog); info fica no console.
    integrations: [Sentry.consoleLoggingIntegration({ levels: [...SENTRY_LOG_LEVELS] })],
  });
}
