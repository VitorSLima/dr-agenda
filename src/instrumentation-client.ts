import * as Sentry from "@sentry/nextjs";

import { getSentryOptions } from "@/lib/observability/sentry-shared";

// Sem Replay, Feedback ou Profiling (dado de saúde): não adicionar essas integrações.
const options = getSentryOptions(process.env.NEXT_PUBLIC_SENTRY_DSN);

if (options) {
  // Sem consoleLoggingIntegration no navegador: console.error de componente carrega texto livre
  // (nome de paciente renderizado) que regex não pega. Erros chegam por captureException.
  Sentry.init(options);
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
