import * as Sentry from "@sentry/nextjs";

import { getSentryOptions, SENTRY_LOG_LEVELS } from "@/lib/observability/sentry-shared";

const options = getSentryOptions(process.env.SENTRY_DSN);

if (options) {
  Sentry.init({
    ...options,
    integrations: [Sentry.consoleLoggingIntegration({ levels: [...SENTRY_LOG_LEVELS] })],
  });
}
