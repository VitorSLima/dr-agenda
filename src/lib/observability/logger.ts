/**
 * Logger JSON estruturado, sem dependência do projeto além de ./redact
 * (copie a pasta `observability` para outro repositório). Uma linha JSON por
 * evento no console, que Vercel e Cloudflare já guardam. Roda em Node, Edge e Workers.
 *
 * LGPD: chaves sensíveis viram "[redacted]" em qualquer nível, valores passam pelos
 * regex de PII e erros de banco viram só tipo + código. Nunca logue corpo de
 * request, query string, objeto de paciente/usuário inteiro nem payload de webhook.
 */
import { redact, scrubString, serializeError } from "./redact";

export { redact,REDACTED } from "./redact";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogFields = {
  requestId?: string;
  traceId?: string;
  route?: string;
  /** Só o id interno do usuário, nunca e-mail ou nome. */
  userId?: string;
  durationMs?: number;
  err?: unknown;
  [key: string]: unknown;
};

export type Logger = {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
};

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Ids passam pelos regex de valor. requestId e traceId (x-vercel-id tem timestamp de
 * 13 dígitos) pulam só os padrões numéricos; userId passa por todos.
 */
const ID_FIELDS = { requestId: false, traceId: false, userId: true } as const;

function minLevel(): LogLevel {
  return process.env.NODE_ENV === "production" ? "info" : "debug";
}

export function createLogger(base: LogFields = {}): Logger {
  const emit = (level: LogLevel, msg: string, fields?: LogFields) => {
    if (LEVELS[level] < LEVELS[minLevel()]) return;
    let line: string;
    const ts = new Date().toISOString();
    try {
      const { err, ...rest } = { ...base, ...fields };
      const ids: Record<string, string> = {};
      for (const [key, numeric] of Object.entries(ID_FIELDS)) {
        if (rest[key] !== undefined) {
          ids[key] = scrubString(String(rest[key]).slice(0, 128), { numeric });
        }
        delete rest[key];
      }
      const entry: Record<string, unknown> = {
        ...redact(rest),
        ...ids,
        ts,
        level,
        msg: scrubString(String(msg)),
      };
      if (err !== undefined) entry.err = serializeError(err);
      line = JSON.stringify(entry);
    } catch {
      line = JSON.stringify({ ts, level, msg: "[unloggable]", logError: true });
    }
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  };

  return {
    debug: (msg, fields) => emit("debug", msg, fields),
    info: (msg, fields) => emit("info", msg, fields),
    warn: (msg, fields) => emit("warn", msg, fields),
    error: (msg, fields) => emit("error", msg, fields),
    child: (fields) => createLogger({ ...base, ...fields }),
  };
}

export const logger = createLogger();
