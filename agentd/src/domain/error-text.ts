/**
 * What may leave the daemon as error text. Pi and the providers put stack traces, request URLs, and whole response bodies
 * into `error.message`; the journal and the CLI keep that text, the log keeps it, and the user reads a sentence instead.
 *
 * - `redactSecrets`: for text that is kept (journal, logs). Only credentials change, so error matching still works.
 * - `errorExplanation`: one line a person can read, or nothing. Never a stack, a path, a URL, or JSON.
 */

const REDACTED = "[redacted]";

/** Names whose value is a credential, in JSON, a query string, or `key=value` text. */
const SECRET_NAMES = [
  "access_?token", "refresh_?token", "id_?token", "auth_?token", "session_?token", "api_?key", "x-api-key",
  "client_?secret", "code_?verifier", "password", "secret", "dpop_?key", "authorization_?code", "device_?code",
].join("|");

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // "refresh_token": "...", and the same with its quotes escaped inside another JSON string.
  [new RegExp(`(["'](?:${SECRET_NAMES}|access|refresh)["']\\s*:\\s*")(?:\\\\.|[^"\\\\])+`, "gi"), `$1${REDACTED}`],
  [new RegExp(`(\\\\"(?:${SECRET_NAMES}|access|refresh)\\\\"\\s*:\\s*\\\\")[^"\\\\]+`, "gi"), `$1${REDACTED}`],
  // Header lines: everything after the name belongs to the credential.
  [/\b((?:proxy-)?authorization|x-api-key|api-key|(?:set-)?cookie)(["']?\s*:\s*["']?)[^\r\n"']+/gi, `$1$2${REDACTED}`],
  // key=value, key: value, and environment variables such as ANTHROPIC_API_KEY=...
  [new RegExp(`((?:\\b|_)(?:${SECRET_NAMES})["']?\\s*[=:]\\s*["']?)(?!(?:required|missing|invalid|expired|not|is)\\b)[^\\s&;,"'{}\\[]+`, "gi"), `$1${REDACTED}`],
  [/([?&](?:code|token|key|state)=)[^\s&;,"']+/gi, `$1${REDACTED}`],
  // An authorization code, not an errno (`code=ENOTFOUND`).
  [/\b(code=)(?=[^\s&;,"']*[a-z0-9])[^\s&;,"']{12,}/g, `$1${REDACTED}`],
  [/(\/\/[^\s/:@]+:)[^\s/@]+(?=@)/g, `$1${REDACTED}`],
  // A scheme followed by a token, not by a word ("Basic authentication is not supported").
  [/\b(Bearer|Basic|DPoP)\s+(?=[A-Za-z]*[0-9._~+/=-]|[A-Za-z]{24})[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{12,}/g, REDACTED],
  [/\b(?:gh[oprsu]_|github_pat_|xox[abeoprs]-|xapp-|ya29\.|AIza|gsk_|1\/\/0)[A-Za-z0-9._-]{10,}/g, REDACTED],
  [/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]*)?/g, REDACTED],
];

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}

/** An error can quote a whole web page. What it is about stands at the start, and matching must not hold the event loop. */
const READ_CHAR_LIMIT = 20_000;

/** The text before the first stack trace: Pi's `; stack=...` or V8's `    at fn (file:line:column)` lines. */
export function withoutStackTrace(text: string): string {
  const read = text.slice(0, READ_CHAR_LIMIT);
  const start = read.search(/\bstack=|\n[ \t]*at[ \t]+\S/);
  const kept = (start < 0 ? read : read.slice(0, start)).trim();
  return kept.endsWith(";") ? kept.slice(0, -1).trim() : kept;
}

const EXPLANATION_CHAR_LIMIT = 200;

/**
 * An error Picky or the system worded for the user, or nothing when it carries a stack, a response body, or a path inside the
 * app. An address keeps only its host, which says what could not be reached. A folder of the user's own stays: it says which
 * one to look at. `PickyErrorText.swift` is the same rule, and `contracts/errors/presentable-error-text.json` holds both to it.
 */
export function presentableErrorText(raw: string): string | undefined {
  const text = redactSecrets(raw.slice(0, READ_CHAR_LIMIT).replace(WEB_ADDRESS, "$1")).trim();
  return text && !INTERNAL_DETAIL.test(text) ? text : undefined;
}

const INTERNAL_DETAIL = /\n[ \t]*at[ \t]+\S|\b(?:stack|url|body)=|file:\/\/|node_modules|\.app\/Contents\/|\{\s*\\?"|<\/?(?:!doctype|[a-z][a-z0-9]*)(?:\s[^<>]*)?(?:>|$)|\[redacted\]/i;
const WEB_ADDRESS = /https?:\/\/(?:[^\s/@]+@)?([^\s/?#"')\],]+)[^\s"')\],]*/gi;

/** The provider's own words, or the first line of the error, when a person can read it. */
export function errorExplanation(raw: string): string | undefined {
  const text = withoutStackTrace(redactSecrets(raw.slice(0, READ_CHAR_LIMIT)));
  const line = providerMessage(text) ?? firstLine(withoutStatus(text));
  if (!line || hasTechnicalDetail(line)) return undefined;
  return line.length > EXPLANATION_CHAR_LIMIT ? `${line.slice(0, EXPLANATION_CHAR_LIMIT - 1)}…` : line;
}

/** A stack frame, a URL, a file path, or JSON: for whoever reads the log, not for the conversation. */
function hasTechnicalDetail(line: string): boolean {
  return /\b[a-z][a-z0-9+.-]*:\/\/|\bfile:/i.test(line)
    || /(?:^|[\s("'=`:])(?:~|\.{0,2})\/[\w.@+-]+/.test(line)
    || /\b[A-Za-z]:\\/.test(line)
    || /<\/?(?:!doctype|[a-z][a-z0-9]*)(?:\s[^<>]*)?(?:>|$)|\b(?:Type|Reference|Range|Syntax)Error\b|Cannot read propert|is not a function|\(no body\)/i.test(line)
    || /[{}]|\[\s*["{[]|node_modules|\.[cm]?[jt]s:\d+|\[redacted\]/.test(line)
    || /\b(?:body|details|errno)=/.test(line);
}

/** `error.message`, `message`, or OAuth's `error_description` of the JSON body inside the text. */
function providerMessage(text: string): string | undefined {
  const body = jsonObjectIn(text);
  if (!body) return undefined;
  const nested = isRecord(body.error) ? body.error.message : undefined;
  const candidate = [nested, body.message, body.error_description, body.error].find((value) => typeof value === "string" && value.trim());
  return typeof candidate === "string" ? firstLine(candidate) : undefined;
}

/** The first complete JSON object in the text. */
export function jsonObjectIn(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let quoted = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === "\\") index += 1;
      else if (char === "\"") quoted = false;
    } else if (char === "\"") quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && (depth -= 1) === 0) {
      try {
        const parsed: unknown = JSON.parse(text.slice(start, index + 1));
        return isRecord(parsed) ? parsed : undefined;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function withoutStatus(text: string): string {
  return text.replace(/^(?:Error:\s*)?\d{3}(?=\D|$)[\s:-]*/, "");
}

function firstLine(text: string): string | undefined {
  return text.split(/\r?\n/).map((part) => part.trim()).find(Boolean);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
