import * as Sentry from "@sentry/nextjs";

import { getSentryOptions } from "@/lib/observability/sentry-shared";

const options = getSentryOptions(process.env.SENTRY_DSN);

if (options) Sentry.init(options);
