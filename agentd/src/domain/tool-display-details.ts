/**
 * The part of a Pi tool result's `details` that the tool call panel draws.
 *
 * Pi keeps UI facts beside the text the model reads: an edit's diff with file
 * line numbers, a todo list's tasks, the queries of a web search. Only the
 * fields listed here leave the daemon, per tool. Anything else in `details`
 * (a background command's full environment prefix, truncated copies of the
 * output) stays in the session file.
 */
export const TOOL_DISPLAY_DETAILS_MAX_LENGTH = 65_536;

type Picked = Record<string, unknown>;
type ObjectValue = Record<string, unknown>;

const object = (value: unknown): ObjectValue | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : undefined;

function pick(source: ObjectValue, keys: readonly string[], accept: (value: unknown) => boolean): Picked {
  const out: Picked = {};
  for (const key of keys) {
    if (key in source && accept(source[key])) out[key] = source[key];
  }
  return out;
}

const isNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const isString = (value: unknown) => typeof value === "string";
const isScalar = (value: unknown) => isNumber(value) || isString(value) || typeof value === "boolean";

function list(value: unknown, keys: readonly string[]): Picked[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item) => {
    const entry = object(item);
    if (!entry) return [];
    const picked = pick(entry, keys, isScalar);
    return Object.keys(picked).length > 0 ? [picked] : [];
  });
}

function project(toolName: string, details: ObjectValue): Picked {
  switch (toolName) {
    case "edit":
      return pick(details, ["diff", "firstChangedLine"], (value) => isString(value) || isNumber(value));
    case "bash":
    case "bash_async":
      return pick(details, ["exitCode", "runtimeMs", "fullOutputPath", "logPath", "jobId", "status", "timeoutSeconds"], isScalar);
    case "grep":
      return pick(details, ["matchLimitReached", "linesTruncated"], isScalar);
    case "find":
      return pick(details, ["resultLimitReached"], isScalar);
    case "todo_write": {
      const tasks = list(details.tasks, ["id", "content", "status"]);
      return tasks ? { tasks } : {};
    }
    case "web_search": {
      const queries = Array.isArray(details.queries) ? details.queries.filter(isString) : undefined;
      return { ...(queries ? { queries } : {}), ...pick(details, ["totalResults"], isNumber) };
    }
    case "memory_recall": {
      const matches = list(details.matches, ["scope", "tier", "topic", "title"]);
      return { ...(matches ? { matches } : {}), ...pick(details, ["total"], isNumber) };
    }
    case "subagent": {
      const launches = list(details.launches, ["agent", "runId"]);
      return launches ? { launches } : {};
    }
    case "codemode": {
      const calls = list(details.calls, ["name"]);
      return { ...(calls ? { calls } : {}), ...pick(details, ["fullOutputPath"], isString) };
    }
    default:
      return {};
  }
}

/**
 * JSON of the listed `details` fields, or undefined when the tool has none.
 * An edit whose diff alone passes the size bound loses the diff, not the call.
 */
export function toolDisplayDetails(toolName: unknown, details: unknown): string | undefined {
  const source = object(details);
  if (typeof toolName !== "string" || !source) return undefined;
  const picked = project(toolName, source);
  if (Object.keys(picked).length === 0) return undefined;
  let encoded = JSON.stringify(picked);
  if (encoded.length > TOOL_DISPLAY_DETAILS_MAX_LENGTH && "diff" in picked) {
    const { diff: _diff, ...rest } = picked;
    encoded = JSON.stringify(rest);
    if (Object.keys(rest).length === 0) return undefined;
  }
  return encoded.length <= TOOL_DISPLAY_DETAILS_MAX_LENGTH ? encoded : undefined;
}
