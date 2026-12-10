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
  "pacientes", "clientes", "patients", "customers",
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

/**
 * Texto de erro de banco em qualquer string (não só em Error). Ao achar o marcador, apaga
 * TUDO depois dele até o fim da string (aspas, quebra de linha e tamanho do valor não importam):
 * `Key (col)=...`, `invalid input syntax for type x: ...`, Prisma e `Failed query`.
 * Em JSON escapado do console, isso apaga o resto do campo e o que vem depois: erra para o lado seguro.
 */
const DB_TEXT_SCRUBBERS: ReadonlyArray<[RegExp, string]> = [
  [/(\b(?:Key|Chave) \([^)\n]{0,128}\)=)[\s\S]*/gi, `$1${REDACTED}`],
  [
    /((?:invalid input (?:syntax|value)|(?:sintaxe|valor) de entrada é inválid[ao])[^:\n]{0,80}:)[\s\S]*/gi,
    `$1 ${REDACTED}`,
  ],
  [/(Invalid `prisma\.[^`\n]{0,128}` invocation:)[\s\S]*/g, `$1 ${REDACTED}`],
  [/(Failed query:)[\s\S]*/g, `$1 ${REDACTED}`],
];

/** Padrões numéricos: casam também em ids longos (timestamps), então ficam fora dos ids de request/trace. */
const NUMERIC_PATTERNS: readonly RegExp[] = [
  /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, // CNPJ
  /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, // CPF
  /\b(?!1[5-9]\d{11}(?![ .\-/]?\d)\b)(?:\d[ .\-/]?){13,19}\b/g, // cartão, separador espaço . - / (exceção: timestamp em ms = exatamente 13 dígitos, nada depois)
  /(?<!\d)(?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]?(?:9[\s.-]?)?\d{4}[\s.-]?\d{4}\b/g, // telefone BR (hífen, espaço ou ponto; 9 solto)
];

export const VALUE_PATTERNS: readonly RegExp[] = [...TOKEN_PATTERNS, ...NUMERIC_PATTERNS];

/** Strings maiores que isso são cortadas antes dos regex (custo previsível). */
export const MAX_SCRUB_LENGTH = 8_192;
const TRUNCATED = "[truncated]";

export function isBlockedKey(key: string): boolean {
  const k = key
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[_\-\s]/g, "");
  if ((BLOCKED_KEY_EQUALS as readonly string[]).includes(k)) return true;
  return BLOCKED_KEY_CONTAINS.some((term) => k.includes(term));
}

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);
const isPhoneChar = (ch: string) => /[\s\d()+.\-]/.test(ch);

/**
 * Corta em MAX_SCRUB_LENGTH sem deixar token pela metade (e-mail, telefone): recua até o
 * último espaço, descarta o resto sem espaço e os dígitos e separadores finais. Linear.
 */
function clip(input: string): string {
  if (input.length <= MAX_SCRUB_LENGTH) return input;
  let end = MAX_SCRUB_LENGTH;
  if (!isSpace(input[end])) {
    while (end > 0 && !isSpace(input[end - 1])) end--;
  }
  while (end > 0 && isPhoneChar(input[end - 1]!)) end--;
  return input.slice(0, end) + TRUNCATED;
}

/**
 * Aplica os regex de valor numa string solta (cortada em MAX_SCRUB_LENGTH).
 * `numeric: false` pula CPF, CNPJ, cartão e telefone: para ids de request/trace.
 */
export function scrubString(input: string, opts: { numeric?: boolean } = {}): string {
  let out = clip(input);
  for (const [re, to] of DB_TEXT_SCRUBBERS) out = out.replace(re, to);
  for (const re of TOKEN_PATTERNS) out = out.replace(re, REDACTED);
  if (opts.numeric !== false) {
    for (const re of NUMERIC_PATTERNS) out = out.replace(re, REDACTED);
  }
  return out;
}

const PERCENT_RUN = /(?:%[0-9a-fA-F]{2})+/g;

/** Decodifica só as sequências %XX válidas (um "%" solto não impede o resto). */
function decodeLoose(input: string): string {
  return input.replace(PERCENT_RUN, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** Decodifica até estabilizar (máx. 3 passadas) e testa o segmento em cada forma. */
function hasPii(segment: string): boolean {
  let cur = segment;
  for (let i = 0; i < 4; i++) {
    if (scrubString(cur) !== cur) return true;
    const next = decodeLoose(cur);
    if (next === cur) return false;
    cur = next;
  }
  return false;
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

/** SQLSTATE tem 5 caracteres e sempre ao menos um dígito (EPIPE, ECONN... não são banco). */
const SQLSTATE = /^(?=.*\d)[0-9A-Z]{5}$/;
/** Nome de classe de erro de banco (QueryFailedError, DatabaseError, SqlError...), sem lista de drivers. */
const DB_ERROR_NAME = /(?:Query|Database|Sql|Db)\w*Error$|^Postgres\w*Error$/i;

const DB_MESSAGE_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  // Postgres, inglês
  [/duplicate key value|violates unique constraint|\bKey \([^)]*\)=\(.*\) already exists/i, "23505"],
  [/violates foreign key constraint|\bKey \([^)]*\)=\(.*\) is not present/i, "23503"],
  [/violates not-null constraint/i, "23502"],
  [/violates check constraint/i, "23514"],
  [/invalid input (syntax|value) for (type |enum )?\w+/i, "22P02"],
  [/\b(relation|column|table) "[^"]*" (of relation "[^"]*" )?(does not exist|already exists)/i, "42P01"],
  // Postgres, português
  [/\bChave \([^)]*\)=\(.*\) já existe|duplicar valor da chave|viola a restrição de unicidade/i, "23505"],
  [/\bChave \([^)]*\)=\(.*\) não está presente|viola a restrição de chave estrangeira/i, "23503"],
  [/valor nulo na coluna|viola a restrição de não-nulo/i, "23502"],
  [/viola a restrição de verificação/i, "23514"],
  [/sintaxe de entrada é inválida|valor de entrada é inválido/i, "22P02"],
  [/\b(relação|coluna|tabela) "[^"]*" (da relação "[^"]*" )?(não existe|já existe)/i, "42P01"],
  // genéricos
  [/\b(?:Key|Chave) \([^)]*\)=\(/i, "error"],
  [/^\s*Failed query:/, "query-failed"],
  [/^\s*Invalid `prisma\./i, "error"],
];

/** Código de banco inferido do texto da mensagem (erro sem `code`); undefined se não parece erro de banco. */
export function inferDbCode(message: string): string | undefined {
  const head = message.slice(0, MAX_SCRUB_LENGTH);
  for (const [re, code] of DB_MESSAGE_PATTERNS) if (re.test(head)) return code;
  return undefined;
}

/** Níveis da cadeia `cause` lidos; além disso o resto é tratado como erro de banco desconhecido. */
export const MAX_CAUSE_DEPTH = 10;

const hasStr = (o: object, k: string) => typeof (o as Record<string, unknown>)[k] === "string";

/**
 * Procura sinal de erro de banco na cadeia `cause` (até MAX_CAUSE_DEPTH níveis; o que passar disso vira "error"), nesta ordem:
 * 1) `code` SQLSTATE ou Prisma (Pxxxx); 2) formato do pg (`severity` + `routine`) ou nome de classe
 * terminado em QueryError/DatabaseError/SqlError/DbError, código "error"; 3) padrões do texto da mensagem (en e pt-BR).
 */
export function findDbCode(err: unknown): string | undefined {
  const chain: object[] = [];
  let cur: unknown = err;
  for (let i = 0; cur && typeof cur === "object" && i < MAX_CAUSE_DEPTH; i++) {
    chain.push(cur);
    cur = (cur as { cause?: unknown }).cause;
  }
  // Cadeia mais longa que o limite: o resto não é lido, então vale como erro de banco desconhecido.
  const beyondLimit = Boolean(cur) && typeof cur === "object";
  for (const e of chain) {
    const { code } = e as { code?: unknown };
    if (typeof code === "string" && (SQLSTATE.test(code) || /^P\d{4}$/.test(code))) return code;
  }
  for (const e of chain) {
    if (hasStr(e, "severity") && hasStr(e, "routine")) return "error";
    const { name } = e as { name?: unknown };
    if (typeof name === "string" && DB_ERROR_NAME.test(name)) return "error";
  }
  for (const e of chain) {
    const { message } = e as { message?: unknown };
    if (typeof message === "string") {
      const inferred = inferDbCode(message);
      if (inferred) return inferred;
    }
  }
  return beyondLimit ? "error" : undefined;
}

/**
 * Mensagem segura de um erro. Erros de banco (Prisma, pg, drizzle "Failed query")
 * colocam valores no texto: viram só `<tipo>: <code>`, com ou sem `code` no objeto.
 * Os demais passam pelos regex.
 */
export function safeErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return scrubString(String(err));
  const code = findDbCode(err);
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
  for (const rawKey of Object.keys(obj)) {
    const key = scrubString(rawKey); // PII usada como chave ({ "a@b.com": 1 })
    if (isBlockedKey(rawKey)) {
      out[key] = REDACTED;
      continue;
    }
    try {
      out[key] = walk((obj as Record<string, unknown>)[rawKey], next, depth + 1, budget);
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
  for (const [k, v] of Object.entries(value)) out[scrubString(k)] = walkValues(v, depth + 1, budget);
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
