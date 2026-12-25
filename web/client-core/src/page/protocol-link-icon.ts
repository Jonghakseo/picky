/** The icon of a site a conversation links to. */
export interface LinkIconCommands {
  /** The icon of the site an http(s) link leads to, as an address an `<img>` takes. Null: it has none, for this run. */
  "link.icon": { args: { url: string }; result: { icon: string | null } };
}
