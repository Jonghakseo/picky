/**
 * Which URLs the Host lets into a GitHub event. The app opens them in the browser on a button press, and they come from GitHub's
 * answers (and, for CI, from whatever service reports a status), so a value that is not a plain web address is left out.
 */

function parse(value: string | undefined): URL | undefined {
  if (value === undefined) return undefined;
  try {
    const url = new URL(value);
    // Credentials in a link are how a page pretends to be another host.
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
    return url;
  } catch {
    return undefined;
  }
}

/** A page on github.com or one of its own subdomains: a pull request, a review thread, a Pickle's own GitHub page. */
export function githubWebUrl(value: string | undefined): string | undefined {
  const url = parse(value);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();
  return host === "github.com" || host.endsWith(".github.com") ? value : undefined;
}

/**
 * A CI job's page. A status that an external CI service reports links to that service, so any https host is fine; no other scheme
 * (`javascript:`, `file:`, `http:`, an app's own scheme) is.
 */
export function ciJobUrl(value: string | undefined): string | undefined {
  return parse(value) ? value : undefined;
}
