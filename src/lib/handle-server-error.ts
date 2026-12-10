import * as Sentry from "@sentry/nextjs";
import { headers } from "next/headers";
import { DEFAULT_SERVER_ERROR_MESSAGE } from "next-safe-action";

import { logger } from "@/lib/observability/logger";
import { REQUEST_ID_HEADER } from "@/lib/observability/request-id";

/** Erros esperados dos middlewares das actions (sessão expirada, usuário sem clínica): só log warn. */
const EXPECTED_ERRORS = new Set(["Unauthorized", "Clinic not found"]);

/**
 * handleServerError do next-safe-action: loga e captura o erro, e devolve sempre
 * a mensagem genérica (nunca a interna). Não loga clientInput.
 */
export async function handleServerError(error: Error) {
  let requestId: string | undefined;
  try {
    requestId = (await headers()).get(REQUEST_ID_HEADER) ?? undefined;
  } catch {
    // fora de um contexto de request
  }
  if (EXPECTED_ERRORS.has(error.message)) {
    logger.warn("server action rejected", { requestId, err: error });
    return DEFAULT_SERVER_ERROR_MESSAGE;
  }
  logger.error("server action failed", { requestId, err: error });
  Sentry.captureException(error, { tags: { requestId } });
  return DEFAULT_SERVER_ERROR_MESSAGE;
}
