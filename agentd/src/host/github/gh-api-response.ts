import type { HeaderMap } from "./rate-limit-policy.js";

export interface GhApiResponse {
  status: number;
  /** Header names lower-case. */
  headers: HeaderMap;
  body: string;
}

/**
 * The output of `gh api -i`: the status line, the headers, a blank line, then the body. `gh` prints it even when the status is an
 * error (and then exits 1), so the reading does not depend on the exit code. A redirect or a `100 Continue` puts more than one head
 * in front of the body; the last one is the answer.
 */
export function parseGhApiResponse(stdout: string): GhApiResponse | undefined {
  let rest = stdout;
  let response: GhApiResponse | undefined;
  while (rest.startsWith("HTTP/")) {
    const crlf = rest.indexOf("\r\n\r\n");
    const lf = rest.indexOf("\n\n");
    const end = crlf >= 0 && (lf < 0 || crlf < lf) ? { at: crlf, length: 4 } : lf >= 0 ? { at: lf, length: 2 } : undefined;
    const head = end ? rest.slice(0, end.at) : rest;
    const body = end ? rest.slice(end.at + end.length) : "";
    const [statusLine = "", ...lines] = head.split(/\r?\n/);
    const status = /^HTTP\/\S+\s+(\d{3})/.exec(statusLine)?.[1];
    if (status === undefined) return undefined;
    const headers: Record<string, string> = {};
    for (const line of lines) {
      const colon = line.indexOf(":");
      if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    response = { status: Number(status), headers, body };
    rest = body;
  }
  return response;
}
