/** The links a Pickle collected, as the context details show them (`PickyConversationContextLineView.linkBadges`). */
import type { PickyArtifact } from "@src/protocol";
import { linkBadgeKind, linkBadgeReference, type LinkBadgeKind } from "@ui/room/policy/artifact-links";

const MOST_BADGES = 6;
/** Services whose links have a number or key of their own; one without it is called by its title. */
const NAMED: ReadonlySet<LinkBadgeKind> = new Set(["github", "jira", "linear"]);

export interface LinkBadge { id: string; kind: LinkBadgeKind; url: string; title: string; text?: string }

/** Everything but files, which have a list of their own. */
export const trayArtifacts = (artifacts: readonly PickyArtifact[]): PickyArtifact[] => artifacts.filter(({ kind }) => kind !== "file");

/** A pull request by its repository and number, whatever stands behind that (`linkBadgeArtifacts(suppressingPullRequest:)`). */
function shownKey(address: string): string {
  const [, owner, name, number] = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/i.exec(address) ?? [];
  return number === undefined ? address : `${owner}/${name}#${number}`.toLowerCase();
}

/**
 * `shown`: the pull request that is there already as the chip, left out with every page of it. `unlinked`: only their exact address, as
 * they have a row of their own. Several links of one service that have no name of
 * their own are told apart by a number.
 */
export function linkBadges(artifacts: readonly PickyArtifact[], shown: readonly string[], unlinked: readonly string[] = []): LinkBadge[] {
  const known = new Set(shown.map(shownKey));
  const listed = new Set(unlinked.map((url) => url.toLowerCase()));
  const links = trayArtifacts(artifacts).flatMap((artifact): Array<LinkBadge & { alike: string }> => {
    const kind = linkBadgeKind(artifact);
    // An address nobody can open has no badge; the list of links still has its title.
    if (kind === null || !artifact.url || known.has(shownKey(artifact.url)) || listed.has(artifact.url.toLowerCase()) || !URL.canParse(artifact.url)) return [];
    const { href, hostname } = new URL(artifact.url);
    // A plain link has no service: two of one site look the same.
    const alike = kind === "generic" ? hostname.toLowerCase() : kind;
    const text = linkBadgeReference(artifact, kind) ?? (NAMED.has(kind) ? artifact.title : undefined);
    return [{ id: artifact.id, kind, url: href, title: kind === "generic" ? artifact.url : artifact.title, alike, ...(text ? { text } : {}) }];
  });
  return links.slice(0, MOST_BADGES).map(({ alike, ...link }) => {
    const same = links.filter((other) => other.alike === alike);
    return link.text === undefined && same.length > 1 ? { ...link, text: `#${same.findIndex(({ id }) => id === link.id) + 1}` } : link;
  });
}
