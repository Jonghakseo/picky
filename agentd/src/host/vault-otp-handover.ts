/**
 * The first message of the agent that registers a login's one-time code (`PickyVaultOtpHandoff.instruction`). English, like the other
 * bundled guides, with the reply language named. It never asks for the setup key to be written anywhere, and stops at recovery codes.
 * It says "this computer" where the Mac's says "this Mac", and is otherwise the same.
 */
export function vaultOtpHandover({ itemName, hosts, language }: { itemName: string; hosts: readonly string[]; language: "en" | "ko" }): string {
  const sites = hosts.length === 0 ? "the item's site" : hosts.join(", ");
  return `Set up 2-step verification with a one-time password (OTP) for the Vault login named "${itemName}" (site: ${sites}), and register it in Picky's Vault so Picky can make the codes.

Work in the user's Google Chrome with the picky-chrome skill (\`picky chrome\`). Find the Vault item with \`vault_list\`.

1. Open the site's 2-step verification (authenticator app) settings. If the site asks you to sign in first, sign in with \`vault_browser_fill\` using the Vault item; never ask the user for the password.
2. When the page shows a QR code for an authenticator app, register it with \`vault_otp_enroll\`. Picky reads the QR and keeps the key on this computer. If an authenticator app is already in use for this site, the site may issue a new key and the old app's codes stop; the user is asked before you register.
3. The site then asks for a confirmation code. Enter it with \`vault_browser_fill\` using its \`otp\` field, then confirm.
4. Never write the setup key, the QR's text, or any code in the conversation or in a file.
5. If the site shows recovery codes, leave them on the screen, tell the user to save them somewhere safe, and stop. Do not copy them.

Whenever the user has to act (a CAPTCHA, choosing an account, a device prompt), stop, say exactly what to do in Chrome, and continue once they say it is done. If the page looks different from these steps, read the page and find the equivalent control.

When finished, tell the user in one or two sentences that the OTP is registered for this login.

Reply language: ${language === "ko" ? "Korean" : "English"}.`;
}
