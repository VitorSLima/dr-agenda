/**
 * Redação de dados pessoais, sem dependência do projeto (copiável entre repositórios).
 * Usada pelo logger e pelo Sentry (scrubEvent etc.), uma única fonte de verdade.
 * Base: Shared/decisoes/observabilidade-seguranca.md, seções 4 e 5.
 */

export const REDACTED = "[redacted]";

/** Lista A: a chave normalizada é bloqueada se CONTÉM algum termo. */
export const BLOCKED_KEY_CONTAINS = [
  "email", "mail", "phone", "telefone", "celular", "whatsapp", "nome", "name",
  "cpf", "cnpj", "documento", "nascimento", "birth", "endereco", "address",
  "password", "senha", "passwd", "token", "secret", "apikey", "authorization",
  "cookie", "session", "card", "cartao", "cvv", "cvc", "iban", "signature",
  "forwardedfor", "realip", "connectingip", "otp", "dsn", "databaseurl",
  "credential", "prontuario", "anamnese", "diagnostico", "sintoma",
  "medicamento", "alergia", "queixa", "convenio", "carteirinha", "observac",
  "prompt", "resposta", "answer", "conteudo",
  "clientip", "remoteip", "userip",
] as const;

/** Lista B: termos curtos, bloqueados só se a chave normalizada é IGUAL. */
export const BLOCKED_KEY_EQUALS = [
  "ip", "rg", "cep", "zip", "cid", "pix", "key", "code", "body", "query",
  "content", "text", "notes", "notas", "user", "headers",
  "paciente", "cliente", "patient", "customer",
] as const;

/**
 * Regex de valor (seção 5), todos com flag g. Ordem importa: mais específicos primeiro.
 * Quantificadores do e-mail são limitados para evitar custo quadrático.
 */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /eyJ[\w-]+\.[\w-]+\.[\w-]+/g, // JWT
  /Bearer\s+[\w.~+/-]+=*/gi, // Bearer (qualquer caixa)
  /\b(?:sk|rk|pk)_(?:live|test)_\w+\b/g, // chaves Stripe
  /\bwhsec_\w+\b/g,
  /\b\w+:\/\/[^\s:/]+:[^\s@]+@/g, // URL com senha
  /[\w.+-]{1,64}@[\w-]{1,255}\.[\w.-]{1,255}/g, // e-mail
];

/** Padrões numéricos: casam também em ids longos (timestamps), então ficam fora dos ids de request/trace. */
const NUMERIC_PATTERNS: readonly RegExp[] = [
  /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, // CNPJ
  /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, // CPF
  /\b(?:\d[ -]?){13,19}\b/g, // cartão
  /(\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[-\s]?\d{4}\b/g, // telefone BR (hífen ou espaço)
];

export const VALUE_PATTERNS: readonly RegExp[] = [...TOKEN_PATTERNS, ...NUMERIC_PATTERNS];

/** Strings maiores que isso são cortadas antes dos regex (custo previsível). */
export const MAX_SCRUB_LENGTH = 8_192;
const TRUNCATED = "[truncated]";

export function isBlockedKey(key: string): boolean {
  const k = key
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[_\-\s]/g, "");
  if ((BLOCKED_KEY_EQUALS as readonly string[]).includes(k)) return true;
  return BLOCKED_KEY_CONTAINS.some((term) => k.includes(term));
}

/**
 * Aplica os regex de valor numa string solta (cortada em MAX_SCRUB_LENGTH).
 * `numeric: false` pula CPF, CNPJ, cartão e telefone: para ids de request/trace.
 */
export function scrubString(input: string, opts: { numeric?: boolean } = {}): string {
  let out = input.length > MAX_SCRUB_LENGTH ? input.slice(0, MAX_SCRUB_LENGTH) + TRUNCATED : input;
  for (const re of TOKEN_PATTERNS) out = out.replace(re, REDACTED);
  if (opts.numeric !== false) {
    for (const re of NUMERIC_PATTERNS) out = out.replace(re, REDACTED);
  }
  return out;
}

function hasPii(segment: string): boolean {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // percent-encoding inválido: usa o segmento cru
  }
  return scrubString(segment) !== segment || scrubString(decoded) !== decoded;
}

/** Remove query e fragmento; segmentos de path com PII viram `:redacted`. */
export function scrubUrl(input: string): string {
  const scrubPath = (path: string) =>
    path
      .split("/")
      .map((seg) => (hasPii(seg) ? ":redacted" : seg))
      .join("/");

  if (/^[a-z][a-z\d+.-]*:\/\//i.test(input)) {
    try {
      const url = new URL(input);
      return `${url.protocol}//${url.host}${scrubPath(url.pathname)}`;
    } catch {
      // cai no tratamento genérico abaixo
    }
  }
  const [path = ""] = input.split(/[?#]/, 1);
  return scrubPath(path);
}

const SQLSTATE = /^[0-9A-Z]{5}$/;

export function findDbCode(err: unknown, depth = 0): string | undefined {
  if (!err || typeof err !== "object" || depth > 3) return undefined;
  const { code, cause } = err as { code?: unknown; cause?: unknown };
  if (typeof code === "string" && (SQLSTATE.test(code) || /^P\d{4}$/.test(code))) return code;
  return findDbCode(cause, depth + 1);
}

const DB_MESSAGE_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/duplicate key value|violates unique constraint|\bKey \([^)]*\)=\(.*\) already exists/i, "23505"],
  [/violates foreign key constraint|\bKey \([^)]*\)=\(.*\) is not present/i, "23503"],
  [/violates not-null constraint/i, "23502"],
  [/violates check constraint/i, "23514"],
  [/\b(relation|column|table) "[^"]*" (of relation "[^"]*" )?(does not exist|already exists)/i, "42P01"],
  [/^Failed query:/, "query-failed"],
  [/^Invalid `prisma\./i, "error"],
];

/** Código de banco inferido do texto da mensagem (erro sem `code`); undefined se não parece erro de banco. */
export function inferDbCode(message: string): string | undefined {
  const head = message.slice(0, MAX_SCRUB_LENGTH);
  for (const [re, code] of DB_MESSAGE_PATTERNS) if (re.test(head)) return code;
  return undefined;
}

/**
 * Mensagem segura de um erro. Erros de banco (Prisma, pg, drizzle "Failed query")
 * colocam valores no texto: viram só `<tipo>: <code>`, com ou sem `code` no objeto.
 * Os demais passam pelos regex.
 */
export function safeErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return scrubString(String(err));
  const code = findDbCode(err) ?? inferDbCode(err.message);
  if (err.name.startsWith("Prisma") || code) {
    return `${err.name}: ${code ?? "error"}`;
  }
  return scrubString(err.message);
}

export function serializeError(err: unknown): { name: string; message: string; stack?: string } {
  if (!(err instanceof Error)) return { name: "NonError", message: safeErrorMessage(err) };
  const message = safeErrorMessage(err);
  let stack = err.stack;
  if (stack && err.message) stack = stack.split(err.message).join(message);
  return { name: err.name, message, stack: stack ? scrubString(stack) : undefined };
}

const MAX_DEPTH = 8;
/** Máximo de nós visitados por chamada: referências compartilhadas não crescem k^profundidade. */
const MAX_NODES = 2_000;

type Budget = { nodes: number };

function walk(value: unknown, ancestors: object[], depth: number, budget: Budget): unknown {
  if (value === null || value === undefined) return value;
  switch (typeof value) {
    case "string":
      return scrubString(value);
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
  if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? null : obj.toISOString();
  if (obj instanceof Error) return serializeError(obj);
  if (ancestors.includes(obj)) return "[circular]";
  if (depth >= MAX_DEPTH) return "[max-depth]";
  if (++budget.nodes > MAX_NODES) return TRUNCATED;
  const next = [...ancestors, obj];
  if (Array.isArray(obj)) return obj.map((v) => walk(v, next, depth + 1, budget));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (isBlockedKey(key)) {
      out[key] = REDACTED;
      continue;
    }
    try {
      out[key] = walk((obj as Record<string, unknown>)[key], next, depth + 1, budget);
    } catch {
      out[key] = "[unserializable]";
    }
  }
  return out;
}

/** Cópia profunda com valores de chaves bloqueadas trocados e regex aplicados nas strings. */
export function redact<T>(value: T): T {
  return walk(value, [], 0, { nodes: 0 }) as T;
}

function walkValues(value: unknown, depth: number, budget: Budget): unknown {
  if (typeof value === "string") return scrubString(value);
  if (!value || typeof value !== "object" || depth >= MAX_DEPTH) return value;
  if (++budget.nodes > MAX_NODES) return TRUNCATED;
  if (Array.isArray(value)) return value.map((v) => walkValues(v, depth + 1, budget));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = walkValues(v, depth + 1, budget);
  return out;
}

/** Como `redact`, mas só aplica os regex nas strings (mantém todas as chaves). */
export function scrubValues<T>(value: T): T {
  return walkValues(value, 0, { nodes: 0 }) as T;
}

/** Chaves técnicas (nome do SO/navegador) que a lista de bloqueio pegaria por "name": só regex nos valores. */
export const SAFE_TECH_KEYS: ReadonlySet<string> = new Set([
  "os.name",
  "browser.name",
  "runtime.name",
]);
