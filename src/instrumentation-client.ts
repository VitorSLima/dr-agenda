import * as Sentry from "@sentry/nextjs";

import { getSentryOptions, SENTRY_LOG_LEVELS } from "@/lib/observability/sentry-shared";

// Sem Replay, Feedback ou Profiling (dado de saúde): não adicionar essas integrações.
const options = getSentryOptions(process.env.NEXT_PUBLIC_SENTRY_DSN);

if (options) {
  Sentry.init({
    ...options,
    // warn e error do logger vão ao Sentry Logs (passam por scrubLog); info fica no console.
    integrations: [Sentry.consoleLoggingIntegration({ levels: [...SENTRY_LOG_LEVELS] })],
  });
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
