/**
 * Logger JSON estruturado, em arquivo único e sem dependência do projeto
 * (copiável para os outros repositórios). Uma linha JSON por evento no console,
 * que Vercel e Cloudflare já guardam. Roda em Node, Edge e Workers.
 *
 * LGPD: chaves sensíveis viram "[redacted]" em qualquer nível de aninhamento.
 * Nunca logue corpo de request, query string nem texto de paciente.
 */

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

export const REDACTED = "[redacted]";

/** Termos (minúsculos, sem `_` e `-`) que bloqueiam qualquer chave que os contenha. */
export const BLOCKED_KEYS = [
  "email",
  "phone",
  "telefone",
  "celular",
  "nome",
  "name",
  "cpf",
  "cnpj",
  "birth",
  "nascimento",
  "address",
  "endereco",
  "password",
  "senha",
  "token",
  "secret",
  "authorization",
  "cookie",
  "card",
  "apikey",
  "session",
  "body",
  "query",
] as const;

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_DEPTH = 8;

function isBlocked(key: string): boolean {
  const k = key.toLowerCase().replace(/[_-]/g, "");
  return BLOCKED_KEYS.some((b) => k.includes(b));
}

function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack };
  }
  return { name: "NonError", message: String(err) };
}

function sanitize(value: unknown, ancestors: object[], depth: number): unknown {
  if (value === null || value === undefined) return value;
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return Number.isFinite(value) ? value : String(value);
    case "bigint":
      return value.toString();
    case "function":
    case "symbol":
      return undefined;
  }
  const obj = value as object;
  if (obj instanceof Date) {
    return Number.isNaN(obj.getTime()) ? null : obj.toISOString();
  }
  if (obj instanceof Error) return serializeError(obj);
  if (ancestors.includes(obj)) return "[circular]";
  if (depth >= MAX_DEPTH) return "[max-depth]";
  const next = [...ancestors, obj];
  if (Array.isArray(obj)) return obj.map((v) => sanitize(v, next, depth + 1));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (isBlocked(key)) {
      out[key] = REDACTED;
      continue;
    }
    try {
      out[key] = sanitize((obj as Record<string, unknown>)[key], next, depth + 1);
    } catch {
      out[key] = "[unserializable]";
    }
  }
  return out;
}

/** Copia o valor trocando por "[redacted]" as chaves da lista de bloqueio. */
export function redact<T>(value: T): T {
  return sanitize(value, [], 0) as T;
}

function minLevel(): LogLevel {
  return process.env.NODE_ENV === "production" ? "info" : "debug";
}

export type Logger = {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
};

export function createLogger(base: LogFields = {}): Logger {
  const emit = (level: LogLevel, msg: string, fields?: LogFields) => {
    if (LEVELS[level] < LEVELS[minLevel()]) return;
    const { err, ...rest } = { ...base, ...fields };
    const entry: Record<string, unknown> = {
      ...(sanitize(rest, [], 0) as Record<string, unknown>),
      ts: new Date().toISOString(),
      level,
      msg,
    };
    if (err !== undefined) entry.err = serializeError(err);
    let line: string;
    try {
      line = JSON.stringify(entry);
    } catch {
      line = JSON.stringify({ ts: entry.ts, level, msg, logError: "unserializable" });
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
