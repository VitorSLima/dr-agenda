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
] as const;

/** Lista B: termos curtos, bloqueados só se a chave normalizada é IGUAL. */
export const BLOCKED_KEY_EQUALS = [
  "ip", "rg", "cep", "zip", "cid", "pix", "key", "code", "body", "query",
  "content", "text", "notes", "notas", "user", "headers",
] as const;

/** Regex de valor (seção 5), todos com flag g. Ordem importa: mais específicos primeiro. */
export const VALUE_PATTERNS: readonly RegExp[] = [
  /eyJ[\w-]+\.[\w-]+\.[\w-]+/g, // JWT
  /Bearer\s+[\w.~+/-]+=*/g, // Bearer
  /\b(?:sk|rk|pk)_(?:live|test)_\w+\b/g, // chaves Stripe
  /\bwhsec_\w+\b/g,
  /\b\w+:\/\/[^\s:/]+:[^\s@]+@/g, // URL com senha
  /[\w.+-]+@[\w-]+\.[\w.-]+/g, // e-mail
  /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, // CNPJ
  /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, // CPF
  /\b(?:\d[ -]?){13,19}\b/g, // cartão
  /(\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}-?\d{4}\b/g, // telefone BR
];

export function isBlockedKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[_\-\s]/g, "");
  if ((BLOCKED_KEY_EQUALS as readonly string[]).includes(k)) return true;
  return BLOCKED_KEY_CONTAINS.some((term) => k.includes(term));
}

/** Aplica os regex de valor numa string solta. */
export function scrubString(input: string): string {
  let out = input;
  for (const re of VALUE_PATTERNS) out = out.replace(re, REDACTED);
  return out;
}

/** Remove query e fragmento; segmentos de path com PII viram `:redacted`. */
export function scrubUrl(input: string): string {
  const scrubPath = (path: string) =>
    path
      .split("/")
      .map((seg) => (scrubString(seg) === seg ? seg : ":redacted"))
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

/**
 * Mensagem segura de um erro. Erros de banco (Prisma, pg, drizzle "Failed query")
 * colocam valores no texto: viram só `<tipo>: <code>`. Os demais passam pelos regex.
 */
export function safeErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return scrubString(String(err));
  const code = findDbCode(err);
  if (err.name.startsWith("Prisma") || code || err.message.startsWith("Failed query")) {
    return `${err.name}: ${code ?? (err.name.startsWith("Prisma") ? "error" : "query-failed")}`;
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

function walk(value: unknown, ancestors: object[], depth: number): unknown {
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
  const next = [...ancestors, obj];
  if (Array.isArray(obj)) return obj.map((v) => walk(v, next, depth + 1));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (isBlockedKey(key)) {
      out[key] = REDACTED;
      continue;
    }
    try {
      out[key] = walk((obj as Record<string, unknown>)[key], next, depth + 1);
    } catch {
      out[key] = "[unserializable]";
    }
  }
  return out;
}

/** Cópia profunda com valores de chaves bloqueadas trocados e regex aplicados nas strings. */
export function redact<T>(value: T): T {
  return walk(value, [], 0) as T;
}

/** Como `redact`, mas só aplica os regex nas strings (mantém todas as chaves). */
export function scrubValues<T>(value: T, depth = 0): T {
  if (typeof value === "string") return scrubString(value) as T;
  if (!value || typeof value !== "object" || depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => scrubValues(v, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = scrubValues(v, depth + 1);
  return out as T;
}
