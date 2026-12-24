/**
 * Which grammar colors a file: the table of `PickyReviewSyntaxLanguage.language(forPath:)` (PickyReviewSyntax.swift).
 * Files without one keep the plain text color.
 */

const EXTENSIONS = {
  swift: ["swift"],
  javascript: ["js", "mjs", "cjs", "jsx"],
  typescript: ["ts", "mts", "cts"],
  tsx: ["tsx"],
  json: ["json", "jsonc", "xcstrings"],
  bash: ["sh", "bash", "zsh"],
  html: ["html", "htm"],
  css: ["css"],
  scss: ["scss"],
  yaml: ["yml", "yaml"],
  python: ["py", "pyi"],
  go: ["go"],
  markdown: ["md", "markdown", "mdx"],
  toml: ["toml"],
  dockerfile: ["dockerfile"],
  hcl: ["tf", "tfvars", "tofu", "hcl"],
  sql: ["sql"],
  rust: ["rs"],
  java: ["java"],
  c: ["c"],
  objc: ["m", "h"],
  cpp: ["cpp", "cc", "cxx", "hpp", "hh", "hxx"],
  csharp: ["cs"],
  php: ["php"],
  lua: ["lua"],
  xml: ["xml", "plist", "xib", "storyboard", "svg", "xsd", "xsl", "xslt", "csproj", "vbproj", "fsproj", "vcxproj", "proj", "props", "targets", "nuspec", "resx", "xaml", "xcscheme", "xcworkspacedata", "entitlements", "xcprivacy", "stringsdict", "xliff", "xlf"],
  vue: ["vue"],
  kotlin: ["kt", "kts"],
  ruby: ["rb", "rake", "gemspec"],
} as const satisfies Record<string, readonly string[]>;

export type SyntaxLanguage = keyof typeof EXTENSIONS;

/** Files known by name. Other `.config` files can be anything. */
const NAMES: Partial<Record<SyntaxLanguage, readonly string[]>> = {
  json: ["package.resolved"],
  bash: [".bashrc", ".bash_profile", ".zshrc", ".zprofile", ".profile"],
  dockerfile: ["dockerfile", "containerfile"],
  toml: ["cargo.lock", "poetry.lock", "uv.lock", "pipfile"],
  ruby: ["gemfile", "rakefile", "podfile", "fastfile", "appfile", "matchfile", "brewfile", "dangerfile"],
  xml: ["web.config", "app.config", "nuget.config", "packages.config"],
};

function byWord(table: Partial<Record<SyntaxLanguage, readonly string[]>>): ReadonlyMap<string, SyntaxLanguage> {
  return new Map(Object.entries(table).flatMap(([language, words]) => words.map((word) => [word, language as SyntaxLanguage] as const)));
}

const [byExtension, byName] = [byWord(EXTENSIONS), byWord(NAMES)];

export function languageForPath(path: string): SyntaxLanguage | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const known = byName.get(name);
  if (known) return known;
  if (name.startsWith("dockerfile.")) return "dockerfile";
  const dot = name.lastIndexOf(".");
  // `.gitignore` has no extension.
  return dot > 0 ? byExtension.get(name.slice(dot + 1)) : undefined;
}
