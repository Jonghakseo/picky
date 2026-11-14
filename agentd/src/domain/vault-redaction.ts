/**
 * Taking a credential out of text that comes back from where it was used (docs/vault-implementation.md 6, 14): an HTTP response in
 * the Host, a command's output in the daemon. Pure functions; nothing here logs or keeps the value.
 */

export const VAULT_REDACTED = "[redacted]";

const base64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");
const base64url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");
const hex = (text: string): string => Buffer.from(text, "utf8").toString("hex");

/**
 * Every form the credential could come back in: as it is, with its header prefix, base64 (with and without padding, and the URL-safe
 * alphabet), hex (lower and upper case), URL-encoded, and JSON-escaped. Longest first, so `Bearer <value>` goes before `<value>`.
 */
export function vaultRedactionVariants(value: string, prefix: string): string[] {
  const secret = value.trim();
  if (secret === "") return [];
  const header = `${prefix}${secret}`;
  const variants = new Set<string>();
  for (const form of [secret, header]) {
    variants.add(form);
    variants.add(base64(form));
    variants.add(base64(form).replace(/=+$/u, ""));
    variants.add(base64url(form));
    variants.add(hex(form));
    variants.add(hex(form).toUpperCase());
    variants.add(encodeURIComponent(form));
    variants.add(JSON.stringify(form).slice(1, -1));
  }
  variants.delete("");
  return [...variants].sort((a, b) => b.length - a.length);
}

/** Replaces the credential, in every form `vaultRedactionVariants` lists, with `[redacted]`. */
export function redactVaultValue(text: string, value: string, prefix: string): string {
  let result = text;
  for (const variant of vaultRedactionVariants(value, prefix)) result = result.split(variant).join(VAULT_REDACTED);
  return result;
}
