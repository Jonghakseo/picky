import type { GoogleService } from "./schema.js";

const API = "https://www.googleapis.com/auth";

/** The scopes each service group needs. A service counts as granted only when every one of its scopes was. */
export const GOOGLE_SERVICE_SCOPES: Record<GoogleService, readonly string[]> = {
  calendar: [`${API}/calendar.events`, `${API}/calendar.calendarlist.readonly`],
  docs: [`${API}/documents`, `${API}/spreadsheets`],
  drive: [`${API}/drive.file`],
  gmail: [`${API}/gmail.readonly`, `${API}/gmail.compose`],
};

/** Always requested, for the account email shown on the card. */
export const GOOGLE_IDENTITY_SCOPES: readonly string[] = ["openid", "email"];

export const GOOGLE_SERVICES: readonly GoogleService[] = ["calendar", "docs", "drive", "gmail"];
/** What Picky's shared, verified client may request. Gmail's scopes are restricted and go through the user's own client. */
export const WORKSPACE_SERVICES: readonly GoogleService[] = ["calendar", "docs", "drive"];
export const GMAIL_SERVICES: readonly GoogleService[] = ["gmail"];

export function scopesForServices(services: readonly GoogleService[]): string[] {
  return [...new Set([...GOOGLE_IDENTITY_SCOPES, ...services.flatMap((service) => GOOGLE_SERVICE_SCOPES[service])])];
}

/** The services fully covered by a token response's space-separated `scope`. Google may return `email` as a full URL. */
export function grantedServicesFromScope(scope: string): GoogleService[] {
  const granted = new Set(scope.split(/\s+/).filter((item) => item !== ""));
  return GOOGLE_SERVICES.filter((service) => GOOGLE_SERVICE_SCOPES[service].every((needed) => granted.has(needed)));
}

/** Scopes in a granted `scope` string that none of `services` needs. Identity scopes (`openid`, `email`, `profile`) never count. */
export function scopesBeyondServices(scope: string, services: readonly GoogleService[]): string[] {
  const needed = new Set(scopesForServices(services));
  const identity = new Set([...GOOGLE_IDENTITY_SCOPES, "profile", `${API}/userinfo.email`, `${API}/userinfo.profile`]);
  return scope.split(/\s+/).filter((item) => item !== "" && !needed.has(item) && !identity.has(item));
}

export function isGoogleService(value: string): value is GoogleService {
  return (GOOGLE_SERVICES as readonly string[]).includes(value);
}
