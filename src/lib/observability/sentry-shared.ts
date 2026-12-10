/**
 * Config de privacidade do Sentry compartilhada por server, edge e client.
 * Sem dependência do projeto além de ./redact (e tipos do SDK). Copiável.
 * Base: Shared/decisoes/observabilidade-seguranca.md, seções 2, 3 e 5 a 7.
 */
import type {
  Breadcrumb,
  BrowserOptions,
  ErrorEvent,
  Event,
  EventHint,
  Log,
} from "@sentry/nextjs";

import {
  findDbCode,
  inferDbCode,
  isBlockedKey,
  MAX_CAUSE_DEPTH,
  redact,
  REDACTED,
  scrubString,
  scrubUrl,
  scrubValues,
} from "./redact";

type Obj = Record<string, unknown>;
type StreamedSpanJSON = Parameters<NonNullable<BrowserOptions["beforeSendSpan"]>>[0];

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const REQUEST_HEADERS_ALLOW = [
  "user-agent",
  "content-type",
  "accept-language",
  "x-request-id",
  "x-vercel-id",
  "cf-ray",
];
const RESPONSE_HEADERS_ALLOW = ["content-type", "x-request-id"];

/** Contextos técnicos padrão do SDK: sem chave bloqueada (os.name é útil), só regex nos valores. */
const SAFE_CONTEXTS = new Set(["os", "browser", "runtime", "app", "culture", "cloud_resource"]);

/** Hosts cujo tráfego nunca vira breadcrumb (Stripe, Google OAuth, WhatsApp/Meta). */
const BLOCKED_BREADCRUMB_HOSTS =
  /(^|\.)(stripe\.com|accounts\.google\.com|oauth2\.googleapis\.com|graph\.facebook\.com|whatsapp\.com|wa\.me)$/i;

function hostOf(url: string): string {
  try {
    return new URL(url, "http://local.invalid").hostname;
  } catch {
    return "";
  }
}

/** Chaves técnicas (nome do SO/navegador) que a lista de bloqueio pegaria por "name": só regex nos valores. */
export const SAFE_TECH_KEYS: ReadonlySet<string> = new Set([
  "os.name",
  "browser.name",
  "runtime.name",
]);

// ---- eventos -------------------------------------------------------------

function dbMessages(original: unknown): { messages: string[]; code?: string } {
  const messages: string[] = [];
  let code: string | undefined;
  let cur: unknown = original;
  for (let i = 0; i < MAX_CAUSE_DEPTH && cur instanceof Error; i++) {
    const c = findDbCode(cur);
    if (c) {
      code ??= c;
      if (cur.message) messages.push(cur.message);
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  return { messages, code };
}

/** Caminho de frame: tira só ?query e #fragmento. Não passa por scrubUrl (ele troca trechos com "@", como @better-auth). */
const stripQueryAndFragment = (path: string) => path.split(/[?#]/, 1)[0] ?? "";

/** Só campos técnicos do frame; vars, context_line, pre/post_context e o resto ficam de fora. */
function scrubFrame(frame: unknown): Obj | null {
  if (!isObj(frame)) return null;
  const out: Obj = {};
  for (const k of ["filename", "abs_path"]) {
    if (typeof frame[k] === "string") out[k] = stripQueryAndFragment(frame[k]);
  }
  for (const k of ["function", "module"]) {
    if (typeof frame[k] === "string") out[k] = scrubString(frame[k]);
  }
  for (const k of ["lineno", "colno"]) if (typeof frame[k] === "number") out[k] = frame[k];
  if (typeof frame.in_app === "boolean") out.in_app = frame.in_app;
  return out;
}

function scrubStacktrace(stacktrace: unknown): Obj | undefined {
  if (!isObj(stacktrace) || !Array.isArray(stacktrace.frames)) return undefined;
  return { frames: stacktrace.frames.map(scrubFrame).filter(Boolean) };
}

function scrubExceptionValue(v: Obj, db: ReturnType<typeof dbMessages>): Obj {
  const type = typeof v.type === "string" ? v.type : "Error";
  const value = typeof v.value === "string" ? v.value : "";
  const inferred = inferDbCode(value);
  const isDb =
    type.startsWith("Prisma") || inferred !== undefined || db.messages.some((m) => value.includes(m));
  const out: Obj = { ...v, type: scrubString(type) };
  out.value = isDb ? `${type}: ${db.code ?? inferred ?? "error"}` : scrubString(value);
  if (isObj(v.mechanism)) out.mechanism = redact(v.mechanism);
  if ("stacktrace" in v) {
    const stacktrace = scrubStacktrace(v.stacktrace);
    if (stacktrace) out.stacktrace = stacktrace;
    else delete out.stacktrace;
  }
  return out;
}

function scrubRequest(request: Obj): Obj {
  const headers: Obj = {};
  if (isObj(request.headers)) {
    for (const [k, val] of Object.entries(request.headers)) {
      if (REQUEST_HEADERS_ALLOW.includes(k.toLowerCase())) {
        headers[k] = typeof val === "string" ? scrubString(val) : REDACTED;
      }
    }
  }
  // Reconstrói só com campos seguros: cookies, data, query_string e env (IP) ficam de fora.
  const out: Obj = { headers };
  if (typeof request.method === "string") out.method = request.method;
  if (typeof request.url === "string") out.url = scrubUrl(request.url);
  return out;
}

function scrub(event: Obj, hint?: EventHint): Obj {
  const e: Obj = { ...event };

  if (isObj(e.user) && e.user.id !== undefined) e.user = { id: scrubString(String(e.user.id)) };
  else delete e.user;

  if (isObj(e.request)) e.request = scrubRequest(e.request);
  if (isObj(e.extra)) e.extra = redact(e.extra);
  if (isObj(e.tags)) e.tags = scrubTags(e.tags);

  if (isObj(e.contexts)) {
    const contexts: Obj = {};
    for (const [k, v] of Object.entries(e.contexts)) {
      contexts[k] = SAFE_CONTEXTS.has(k) ? scrubValues(v) : k === "trace" ? scrubTrace(v) : redact(v);
    }
    e.contexts = contexts;
  }

  if (typeof e.message === "string") e.message = scrubString(e.message);
  if (isObj(e.logentry)) e.logentry = redact(e.logentry);
  if (typeof e.transaction === "string") e.transaction = scrubUrl(e.transaction);

  if (isObj(e.exception) && Array.isArray(e.exception.values)) {
    const db = dbMessages(hint?.originalException);
    e.exception = {
      ...e.exception,
      values: e.exception.values.map((v) => (isObj(v) ? scrubExceptionValue(v, db) : v)),
    };
  }

  if (Array.isArray(e.breadcrumbs)) {
    e.breadcrumbs = e.breadcrumbs
      .map((b) => (isObj(b) ? scrubBreadcrumb(b as Breadcrumb) : null))
      .filter(Boolean);
  }

  if (Array.isArray(e.spans)) {
    e.spans = e.spans.map((sp) => {
      if (!isObj(sp)) return sp;
      const out: Obj = { ...sp };
      if (typeof out.description === "string") out.description = scrubSpanName(out.description);
      if (isObj(out.data)) out.data = scrubAttributes(out.data);
      return out;
    });
  }
  return e;
}

function scrubTags(tags: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(tags)) {
    out[k] = SAFE_TECH_KEYS.has(k) ? scrubValues(v) : redact({ [k]: v })[k];
  }
  return out;
}

function scrubTrace(trace: unknown): unknown {
  if (!isObj(trace)) return trace;
  return { ...trace, data: isObj(trace.data) ? scrubAttributes(trace.data) : trace.data };
}

/** beforeSend e beforeSendTransaction. Nunca lança: se falhar, descarta o evento. */
export function scrubEvent<T extends Event>(event: T, hint?: EventHint): T | null {
  try {
    return scrub(event as unknown as Obj, hint) as unknown as T;
  } catch {
    return null;
  }
}

// ---- breadcrumbs, spans, logs --------------------------------------------

export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  try {
    const category = breadcrumb.category ?? "";
    // ui.click leva o seletor do elemento (aria-label, title, name): "Editar Maria Silva" vazaria.
    if (category === "ui.input" || category === "ui.click" || category === "console") return null;
    const b: Obj = { ...breadcrumb };
    const data = isObj(b.data) ? { ...b.data } : undefined;
    if (data) {
      if (typeof data.url === "string") {
        if (BLOCKED_BREADCRUMB_HOSTS.test(hostOf(data.url))) return null;
        data.url = scrubUrl(data.url);
      }
      for (const k of ["from", "to"]) {
        if (typeof data[k] === "string") data[k] = scrubUrl(data[k] as string);
      }
      b.data = redact(data);
    }
    if (typeof b.message === "string") b.message = scrubString(b.message);
    return b as Breadcrumb;
  } catch {
    return null;
  }
}

function scrubSpanName(name: string): string {
  return /^[A-Z]+ \//.test(name) || name.startsWith("/") ? scrubUrl(name) : scrubString(name);
}

function scrubAttributeValue(value: unknown, key: string): unknown {
  // Atributo tipado ({ value, unit }): limpa só o valor. Qualquer outro objeto ou array
  // (ex.: parâmetros do console) passa pelo mesmo redact, com a lista de chaves e os regex.
  if (isObj(value) && "value" in value && Object.keys(value).every((k) => k === "value" || k === "unit" || k === "type")) {
    return { ...value, value: scrubAttributeValue(value.value, key) };
  }
  if (value && typeof value === "object") return redact(value);
  if (typeof value !== "string") return value;
  return /url|target|path|route/i.test(key) && !/\s/.test(value)
    ? scrubUrl(value)
    : scrubString(value);
}

function scrubAttributes(attrs: Obj): Obj {
  const out: Obj = {};
  for (const [rawKey, value] of Object.entries(attrs)) {
    const key = scrubString(rawKey);
    if (/(^|[._])(query|fragment|query_string)$/.test(key) || /\.query\./.test(key)) continue;
    if (!key.startsWith("sentry.") && !SAFE_TECH_KEYS.has(key) && isBlockedKey(rawKey)) {
      out[key] = REDACTED;
      continue;
    }
    out[key] = scrubAttributeValue(value, key);
  }
  return out;
}

export function scrubSpan(span: StreamedSpanJSON): StreamedSpanJSON {
  try {
    return {
      ...span,
      name: scrubSpanName(span.name),
      attributes: scrubAttributes(span.attributes as Obj) as StreamedSpanJSON["attributes"],
    };
  } catch {
    // beforeSendSpan não aceita null: devolve um span sem atributos.
    return { ...span, name: REDACTED, attributes: {} };
  }
}

export function scrubLog(log: Log): Log | null {
  try {
    return {
      ...log,
      message: scrubString(String(log.message)),
      attributes: log.attributes ? scrubAttributes(log.attributes) : log.attributes,
    };
  } catch {
    return null;
  }
}

// ---- opções --------------------------------------------------------------

/** Só warn e error vão ao Sentry Logs (registro durável); info fica no console. */
export const SENTRY_LOG_LEVELS = ["warn", "error"] as const;

export const sentryDataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { allow: REQUEST_HEADERS_ALLOW },
    response: { allow: RESPONSE_HEADERS_ALLOW },
  },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

const EU_HOST = /\.ingest\.de\.sentry\.io$/;

/** Só DSN da região UE (`*.ingest.de.sentry.io`) é aceito; qualquer outro vira "sem Sentry". */
export function isEuDsn(dsn: string): boolean {
  try {
    const url = new URL(dsn);
    return url.protocol === "https:" && EU_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Opções do `Sentry.init`, ou null quando não há DSN válido (init condicional:
 * sem DSN o Sentry não inicia e nada sai para a rede).
 * Sem Replay, Feedback ou Profiling: não adicionar essas integrações.
 */
export function getSentryOptions(dsn: string | undefined, nodeEnv = process.env.NODE_ENV) {
  if (!dsn || !isEuDsn(dsn)) return null;
  return {
    dsn,
    dataCollection: sentryDataCollection,
    sendClientReports: true,
    attachStacktrace: true,
    tracesSampleRate: nodeEnv === "production" ? 0.05 : 1.0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    tracePropagationTargets: [/^\//],
    ignoreErrors: [
      "ResizeObserver loop limit exceeded",
      "ResizeObserver loop completed with undelivered notifications.",
    ],
    beforeSend: scrubEvent<ErrorEvent>,
    beforeSendTransaction: scrubEvent,
    beforeSendSpan: scrubSpan,
    beforeSendLog: scrubLog,
    beforeBreadcrumb: scrubBreadcrumb,
  };
}
