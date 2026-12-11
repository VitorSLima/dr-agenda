/**
 * Redação de dados pessoais, sem dependência do projeto (copiável entre repositórios).
 * Usada pelo logger e pelo Sentry (scrubEvent etc.), uma única fonte de verdade.
 * Base: Shared/decisoes/observabilidade-seguranca.md, seções 4 e 5.
 */

export const REDACTED = "[redacted]";

/** Lista A: a chave normalizada é bloqueada se CONTÉM algum termo. */
const BLOCKED_KEY_CONTAINS = [
  "mail", "phone", "telefone", "celular", "whatsapp", "nome", "name",
  "cpf", "cnpj", "documento", "nascimento", "birth", "endereco", "address",
  "password", "senha", "passwd", "token", "secret", "apikey", "authorization",
  "cookie", "session", "card", "cartao", "cvv", "cvc", "iban", "signature",
  "forwardedfor", "realip", "connectingip", "otp", "dsn", "databaseurl",
  "credential", "prontuario", "anamnese", "diagnostico", "sintoma",
  "medicamento", "alergia", "queixa", "convenio", "carteirinha", "observac",
  "prompt", "resposta", "answer", "conteudo",
  "clientip", "remoteip", "userip",
  "logradouro", "complemento", "bairro", "remoteaddr",
] as const;

/** Lista B: termos curtos, bloqueados só se a chave normalizada é IGUAL. */
const BLOCKED_KEY_EQUALS = [
  "ip", "rg", "cep", "zip", "cid", "pix", "key", "code", "body", "query",
  "content", "text", "notes", "notas", "user", "headers",
  "paciente", "cliente", "patient", "customer",
  "pacientes", "clientes", "patients", "customers",
  "rua",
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
  /[\p{L}\p{N}\p{M}._%+-]{1,64}@[\p{L}\p{N}\p{M}-]{1,255}\.[\p{L}\p{N}\p{M}.-]{1,255}/gu, // e-mail (Unicode, inclui marcas combinantes: joão@x.com em NFC e NFD; "@" e "." codificados em %XX chegam já decodificados, ver scrubString)
];

/**
 * "senha=abc", "token: xyz", "Authorization: Basic ...", "cookie: session=..." em texto livre:
 * mantém o nome e o separador, troca só o valor. Sem \b à esquerda (pega access_token=, authToken=).
 * Todos os nomes aceitam "=" e ":", com ou sem aspas na chave (também escapadas: JSON dentro de string).
 * O nome precisa vir colado no separador, então "token expirado", "token_type=" e "Tokens: 3" ficam.
 * Valor:
 *  - com aspas (" ' ou \" escapada, em qualquer nível de escape): até a aspa de fechamento do mesmo
 *    nível, qualquer que seja o tamanho, espaços ou separadores dentro;
 *  - sem aspas: SEMPRE até o fim da linha ("\n"; "\r" solto não encerra: o resto da linha é valor), sem
 *    parar em espaço, & , ; (senha pode ter qualquer um deles). Aspa aberta sem fechamento cai aqui.
 * Linear: o texto já vem cortado em MAX_SCRUB_LENGTH. Idempotente: "[redacted]" vira "[redacted]".
 */
const KEYED_SECRET =
  /(?:senha|password|passwd|pwd|token|secret|api[_-]?key|authorization|cookies?|session(?:[_-]?id)?)(?:\\*["'])?[ \t]*[=:][ \t]*/gi;
const OPEN_QUOTE = /\\*["']/y;
const UNTIL_EOL = /[^\n]*/y;

/** Fim do valor entre aspas: a aspa `quote` precedida por `n` barras (n=0: aspa comum, barras em par). */
function closingQuote(input: string, quote: string, from: number, n: number): number {
  for (let j = input.indexOf(quote, from); j !== -1; j = input.indexOf(quote, j + 1)) {
    let run = 0;
    while (run < j - from && input[j - 1 - run] === "\\") run++;
    if (n === 0 ? run % 2 === 0 : run === n) return j - n;
  }
  return -1;
}

function scrubKeyed(input: string): string {
  let out = "";
  let last = 0;
  KEYED_SECRET.lastIndex = 0;
  for (let m = KEYED_SECRET.exec(input); m; m = KEYED_SECRET.exec(input)) {
    const valueStart = KEYED_SECRET.lastIndex;
    let from = valueStart;
    let to = -1;
    OPEN_QUOTE.lastIndex = valueStart;
    const open = OPEN_QUOTE.exec(input);
    if (open) {
      const quote = open[0].slice(-1);
      from = valueStart + open[0].length;
      to = closingQuote(input, quote, from, open[0].length - 1);
      if (to === -1) from = valueStart; // sem fechamento: regra sem aspas, incluindo a aspa
    }
    if (to === -1) {
      UNTIL_EOL.lastIndex = from;
      to = from + (UNTIL_EOL.exec(input)?.[0].length ?? 0);
      if (input[to - 1] === "\r" && input[to] === "\n") to--; // CRLF: o \r do fim de linha não é valor
    }
    if (to > from) {
      out += input.slice(last, from) + REDACTED;
      last = to;
    }
    KEYED_SECRET.lastIndex = Math.max(to, valueStart);
  }
  return out + input.slice(last);
}

/** Padrões numéricos: casam também em ids longos (timestamps), então ficam fora dos ids de request/trace. */
const NUMERIC_PATTERNS: readonly RegExp[] = [
  /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, // CNPJ
  /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, // CPF
  /\b(?!1[5-9]\d{11}(?![ .\-/]?\d)\b)(?:\d[ .\-/]?){13,19}\b/g, // cartão, separador espaço . - / (exceção: timestamp em ms = exatamente 13 dígitos, nada depois)
  /\b\d{4}(?::\d{4}){3}\b/g, // cartão com ":" (só em grupos de 4: hora 14:30:45 não casa)
  /(?<!\d)(?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]?(?:9[\s.-]?)?\d{4}[\s.-]?\d{4}\b/g, // telefone BR (hífen, espaço ou ponto; 9 solto)
];

/** Strings maiores que isso são cortadas antes dos regex (custo previsível). */
const MAX_SCRUB_LENGTH = 8_192;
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

/** Caracteres de formatação invisíveis (U+200B, U+FEFF, soft hyphen…): não contam para casar PII. */
const CONTROL_FORMAT = /\p{Cf}/gu;

const PERCENT_RUN = /(?:%[0-9a-fA-F]{2})+/g;
/** Níveis máximos de percent-encoding desfeitos (%2540 = 2 níveis). */
const MAX_DECODE_LEVELS = 8;

/** Decodifica uma corrida de %XX. UTF-8 inválido: decodifica só os bytes ASCII, o resto fica como está. */
function decodeRun(run: string): string {
  let out: string;
  try {
    out = decodeURIComponent(run);
  } catch {
    out = run.replace(/%[0-7][0-9a-fA-F]/g, (c) => String.fromCharCode(parseInt(c.slice(1), 16)));
  }
  // Controle decodificado (%0A, %0D…) não vira quebra de linha na saída: vira espaço.
  return out.replace(/[\u0000-\u001f\u007f]/g, " ");
}

/**
 * Desfaz percent-encoding em laço até estabilizar (máx. MAX_DECODE_LEVELS níveis).
 * `stable: false` quando ainda mudava no último nível: não dá para provar que está limpo.
 */
function decodePercent(text: string): { text: string; stable: boolean } {
  let cur = text;
  for (let i = 0; i < MAX_DECODE_LEVELS; i++) {
    const next = cur.replace(PERCENT_RUN, decodeRun);
    if (next === cur) return { text: cur, stable: true };
    cur = next;
  }
  return { text: cur, stable: cur.replace(PERCENT_RUN, decodeRun) === cur };
}

/** NFKC ("＠" largo vira "@", acento decomposto vira letra única) sem caracteres de formatação (U+200B/U+FEFF somem). */
const normalizeText = (text: string) => text.normalize("NFKC").replace(CONTROL_FORMAT, "");

/**
 * Forma dobrada sem decode: entrada limitada a 4x MAX_SCRUB_LENGTH (custo linear e previsível), NFKC, sem Cf.
 */
function fold(text: string): string {
  return normalizeText(text.slice(0, 4 * MAX_SCRUB_LENGTH));
}

/** Forma dobrada com decode de percent em laço antes do NFKC (o decode só encolhe a entrada). */
function foldDecoded(text: string): { text: string; stable: boolean } {
  const d = decodePercent(text.slice(0, 4 * MAX_SCRUB_LENGTH));
  return { text: normalizeText(d.text), stable: d.stable };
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
 * Aplica os regex de valor numa string solta: entrada ≤4x, percent-decode em laço (≤8 níveis),
 * NFKC, sem Cf, clip e regex. `numeric: false` pula CPF, CNPJ, cartão e telefone: para ids de request/trace.
 * Texto limpo sai como entrou (50%25 fica 50%25); com PII na forma decodificada sai a forma decodificada redigida.
 */
export function scrubString(input: string, opts: { numeric?: boolean } = {}): string {
  const run = (folded: string) => {
    // Dobra antes do corte: o teto de MAX_SCRUB_LENGTH vale para a saída (a dobra pode expandir ou encolher).
    let out = clip(folded);
    out = eraseDbText(out);
    for (const re of TOKEN_PATTERNS) out = out.replace(re, REDACTED);
    out = scrubKeyed(out);
    if (opts.numeric !== false) {
      for (const re of NUMERIC_PATTERNS) out = out.replace(re, REDACTED);
    }
    return out;
  };
  const plain = fold(input);
  const plainOut = run(plain);
  const decoded = foldDecoded(input).text;
  if (decoded === plain) return plainOut;
  const decodedOut = run(decoded);
  return decodedOut !== clip(decoded) ? decodedOut : plainOut;
}

/** Versão de pacote colada ao nome (`core@1.7.30`, `@1.0.0-beta.1`, `core%401.7.30` já decodificado): só dígitos e pontos depois do "@". */
const PACKAGE_VERSION = /@\d+(?:\.\d+)+(?:-[\w.]+)?(?![\p{L}\p{N}])/gu;
/** Epoch em ms colado ao nome (`a-1700000000000.js`): 13 dígitos começando com 1. Telefone com DDI 55 e cartão de 13 (4…) seguem redigidos. */
const EPOCH_MS = /(?<!\d)1\d{12}(?!\d)/g;

/**
 * Testa o segmento na forma decodificada (percent em laço, ≤8 níveis) e dobrada (NFKC sem Cf).
 * `frame`: caminho de módulo de frame de stack, onde o hash/epoch de 13 dígitos não é PII.
 * `pkg`: segmento em contexto de pacote (logo depois de `node_modules/` ou `.pnpm/`, ou chunk
 * `node_modules_…`), onde `nome@versão` não é e-mail. Fora disso vale a regra normal.
 */
function hasPii(segment: string, frame = false, pkg = false): boolean {
  const { text, stable } = foldDecoded(segment);
  // Ainda mudando no último nível: não dá para provar que está limpo.
  if (!stable) return true;
  let probe = text;
  if (pkg) probe = probe.replace(PACKAGE_VERSION, "@v");
  if (frame) probe = probe.replace(EPOCH_MS, "0");
  return scrubString(probe) !== probe;
}

/**
 * Remove query e fragmento; segmentos de path com PII viram `:redacted`.
 * `packages: true` (caminho de arquivo em frame de stack): epoch de 13 dígitos fica, e
 * `nome@versão` fica em contexto de pacote (depois de `node_modules/`/`.pnpm/` ou em `node_modules_`).
 */
export function scrubUrl(input: string, opts: { packages?: boolean } = {}): string {
  const frame = opts.packages === true;
  const scrubPath = (path: string) => {
    let prev = "";
    return path
      .split("/")
      .map((seg) => {
        const pkg = frame && (prev === "node_modules" || prev === ".pnpm" || seg.includes("node_modules_"));
        prev = seg;
        return hasPii(seg, frame, pkg) ? ":redacted" : seg;
      })
      .join("/");
  };

  if (/^[a-z][a-z\d+.-]*:\/\//i.test(input)) {
    try {
      const url = new URL(input);
      return `${url.protocol}//${hasPii(url.host) ? ":redacted" : url.host}${scrubPath(url.pathname)}`;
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

/**
 * Marcadores de erro de banco, uma lista só. Usada de duas formas:
 * 1) inferência: `code` do primeiro marcador que casa com a mensagem (erro sem `code`);
 * 2) redação (`eraseAfter` definido): em QUALQUER string, apaga TUDO depois do marcador até o
 *    fim (aspas, quebra de linha e tamanho do valor não importam). Em JSON escapado do console
 *    apaga o resto do campo e o que vem depois: erra para o lado seguro.
 * Ordem importa na inferência: os mais específicos primeiro. `infer: false` = marcador genérico
 * demais para reduzir a mensagem inteira ("index out of range"): só apaga o valor. Cobre en e pt-BR.
 */
type DbMarker = { marker: string; code: string; eraseAfter?: string; infer?: false };
const TO_COLON = String.raw`[^:\n]{0,80}:`;
const KEY = String.raw`\b(?:Key|Chave) \([^)\n]{0,128}\)\s*=`;
const DB_MARKERS: readonly DbMarker[] = [
  // restrições (só inferência: a mensagem não traz o valor)
  { marker: String.raw`duplicate key value|violates unique constraint|duplicar valor da chave|viola a restrição de unicidade`, code: "23505" },
  { marker: String.raw`violates foreign key constraint|viola a restrição de chave estrangeira`, code: "23503" },
  { marker: String.raw`violates not-null constraint|valor nulo na coluna|viola a restrição de não-nulo`, code: "23502" },
  { marker: String.raw`violates check constraint|viola a restrição de verificação`, code: "23514" },
  { marker: String.raw`\b(?:relation|column|table|relação|coluna|tabela) "[^"]*" (?:(?:of|da) relation "[^"]*" )?(?:does not exist|already exists|não existe|já existe)`, code: "42P01" },
  { marker: String.raw`${KEY}\s*\([\s\S]*\)\s+(?:already exists|já existe)`, code: "23505" },
  { marker: String.raw`${KEY}\s*\([\s\S]*\)\s+(?:is not present|não está presente)`, code: "23503" },
  // com valor depois do marcador: inferência e redação
  { marker: String.raw`(?:invalid input (?:syntax|value)|(?:sintaxe|valor) de entrada é inválid[ao])`, code: "22P02", eraseAfter: TO_COLON },
  { marker: String.raw`malformed [\w ]{1,32} literal`, code: "22P02", eraseAfter: TO_COLON, infer: false },
  { marker: String.raw`invalid [\w ]{1,32} value`, code: "22P02", eraseAfter: TO_COLON, infer: false },
  { marker: String.raw`out of range`, code: "22003", eraseAfter: TO_COLON, infer: false },
  { marker: KEY, code: "error", eraseAfter: "" },
  { marker: String.raw`Failed query:`, code: "query-failed", eraseAfter: "" },
  { marker: String.raw`Invalid \`prisma\.[^\`\n]{0,128}\` invocation:`, code: "error", eraseAfter: "" },
];

const DB_INFER = DB_MARKERS.filter((m) => m.infer !== false).map((m) => [new RegExp(m.marker, "i"), m.code] as const);
const DB_ERASE = DB_MARKERS.filter((m) => m.eraseAfter !== undefined).map(
  (m) => new RegExp(`(${m.marker}${m.eraseAfter})[\\s\\S]*`, "gi"),
);

/** Apaga tudo depois de cada marcador de erro de banco (ver DB_MARKERS). */
function eraseDbText(input: string): string {
  let out = input;
  for (const re of DB_ERASE) out = out.replace(re, `$1 ${REDACTED}`);
  return out;
}

/** Código de banco inferido do texto da mensagem (erro sem `code`); undefined se não parece erro de banco. */
export function inferDbCode(message: string): string | undefined {
  const head = message.slice(0, MAX_SCRUB_LENGTH);
  for (const [re, code] of DB_INFER) if (re.test(head)) return code;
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
  if (!value || typeof value !== "object") return value;
  // Abaixo do limite não dá para limpar: troca a subárvore em vez de devolver o original.
  if (depth >= MAX_DEPTH) return REDACTED;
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
