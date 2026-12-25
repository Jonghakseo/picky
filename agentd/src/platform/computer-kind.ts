/** What a computer without a name of its own is called. */
export const computerKind = (platform: NodeJS.Platform = process.platform): "Mac" | "PC" => (platform === "darwin" ? "Mac" : "PC");
