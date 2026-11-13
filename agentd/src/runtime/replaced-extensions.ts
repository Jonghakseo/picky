import type { CreateAgentSessionServicesOptions } from "@earendil-works/pi-coding-agent";

type ResourceLoaderOptions = NonNullable<CreateAgentSessionServicesOptions["resourceLoaderOptions"]>;
type ExtensionsOverride = NonNullable<ResourceLoaderOptions["extensionsOverride"]>;

/**
 * Pi packages whose job Picky now does itself, so Picky's sessions leave them out even when the user has them installed for
 * the Pi CLI. Matched by the package folder in the extension's path, wherever it was installed from.
 *
 * - `pi-extension-auto-name`: Picky names Pickles itself (`picky-auto-name-extension.ts`), with its own setting and model.
 * - `pi-extension-memory-layer`: Picky has the memory tools and the memory index itself (`picky-memory-extension.ts`), on
 *   the same files. Loading both would register every memory tool twice and append the index twice.
 */
const REPLACED_PACKAGE_FOLDERS = ["pi-extension-auto-name", "pi-extension-memory-layer"] as const;

export function isReplacedExtensionPath(path: string): boolean {
  const segments = path.split(/[\\/]/);
  return REPLACED_PACKAGE_FOLDERS.some((folder) => segments.includes(folder));
}

/** `options` with the replaced packages filtered out after any override it already had. */
export function withoutReplacedExtensions(options: CreateAgentSessionServicesOptions["resourceLoaderOptions"]): ResourceLoaderOptions {
  const previous = options?.extensionsOverride;
  const extensionsOverride: ExtensionsOverride = (base) => {
    const result = previous ? previous(base) : base;
    const extensions = result.extensions.filter((extension) => !isReplacedExtensionPath(extension.resolvedPath || extension.path));
    return extensions.length === result.extensions.length ? result : { ...result, extensions };
  };
  return { ...options, extensionsOverride };
}
