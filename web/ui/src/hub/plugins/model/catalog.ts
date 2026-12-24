/**
 * The plugins Picky offers (`PickyCuratedPlugin.curatedDefaults`, `PickyHubPluginMetadata`, the bundled rows of
 * `PickyHubPluginCatalogViewModel`). A second copy of the Swift list: catalog.test.ts compares the two.
 */
import type { SymbolName } from "../../../icon/Icon";

export const CATEGORIES = ["development", "research", "taskManagement", "content"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_KEY: Record<Category, string> = {
  development: "hub.plugins.category.development", research: "hub.plugins.category.research", taskManagement: "hub.plugins.category.taskManagement", content: "hub.plugins.category.content",
};

/** Extensions are code (tools, commands, hooks); skills are instructions. Each has a tab. */
export type ResourceKind = "extension" | "skill";

export interface CatalogPlugin {
  id: string;
  source: string;
  /** What it adds to Pi. Only searched. */
  command: string;
  category: Category;
  icon: SymbolName;
  /** Catalog keys. */
  title: string;
  description: string;
  useCases: readonly string[];
  /** One-time setup of a tool the plugin needs. */
  setup?: string;
  provider?: string;
  kind?: ResourceKind;
  /** Cron: Picky depends on it, so nobody picks it, turns it off or removes it. */
  isRequired?: boolean;
  /** The daemon knows its tools and skills and can find other copies. */
  checksDuplicates?: boolean;
  /** Packages it takes over from; installing removes them first. */
  replaces?: readonly string[];
  /** Published once per language under the same tool names. */
  edition?: { family: string; language: string };
}

export const resourceKind = ({ kind, source }: Pick<CatalogPlugin, "kind" | "source">): ResourceKind => kind ?? (source.includes("/pi-skill-") ? "skill" : "extension");
export const NPM_PROVIDER = "@ryan_nookpi";
export const providerOf = (plugin: CatalogPlugin): string => plugin.provider ?? NPM_PROVIDER;

/** Retired entries stay for the people who have them (`RECOMMENDATIONS` in recommendation.ts). */
export const CURATED: readonly CatalogPlugin[] = [
  { id: "ask-user-question", source: "npm:@ryan_nookpi/pi-extension-ask-user-question", command: "ask_user_question", category: "taskManagement", icon: "questionmark.bubble",
    title: "extensions.curated.askUserQuestion.title", description: "extensions.curated.askUserQuestion.description", useCases: ["hub.plugins.useCase.askUserQuestion.1", "hub.plugins.useCase.askUserQuestion.2"] },
  { id: "generative-ui", source: "npm:@ryan_nookpi/pi-extension-generative-ui", command: "show_widget", category: "content", icon: "rectangle.3.group",
    title: "extensions.curated.generativeUI.title", description: "extensions.curated.generativeUI.description", useCases: ["hub.plugins.useCase.generativeUI.1", "hub.plugins.useCase.generativeUI.2"] },
  { id: "auto-name", source: "npm:@ryan_nookpi/pi-extension-auto-name", command: "auto-name", category: "taskManagement", icon: "textformat.abc",
    title: "extensions.curated.autoName.title", description: "extensions.curated.autoName.description", useCases: ["hub.plugins.useCase.autoName.1", "hub.plugins.useCase.autoName.2"] },
  { id: "delayed-action", source: "npm:@ryan_nookpi/pi-extension-delayed-action", command: "/delay", category: "taskManagement", icon: "clock.arrow.circlepath",
    title: "extensions.curated.delayedAction.title", description: "extensions.curated.delayedAction.description", useCases: ["hub.plugins.useCase.delayedAction.1", "hub.plugins.useCase.delayedAction.2"] },
  { id: "cron", source: "npm:@ryan_nookpi/pi-extension-cron", command: "cron", category: "taskManagement", icon: "calendar.badge.clock", isRequired: true, checksDuplicates: true,
    title: "extensions.curated.cron.title", description: "extensions.curated.cron.description", useCases: ["hub.plugins.useCase.cron.1", "hub.plugins.useCase.cron.2"] },
  { id: "memory-layer", source: "npm:@ryan_nookpi/pi-extension-memory-layer", command: "memory_remember", category: "research", icon: "brain",
    title: "extensions.curated.memoryLayer.title", description: "extensions.curated.memoryLayer.description", useCases: ["hub.plugins.useCase.memoryLayer.1", "hub.plugins.useCase.memoryLayer.2"] },
  { id: "todo-write-overlay", source: "npm:@ryan_nookpi/pi-extension-todo-write-overlay", command: "todo_write", category: "taskManagement", icon: "checklist",
    title: "extensions.curated.todoWriteOverlay.title", description: "extensions.curated.todoWriteOverlay.description", useCases: ["hub.plugins.useCase.todoWriteOverlay.1", "hub.plugins.useCase.todoWriteOverlay.2"] },
  { id: "subagent", source: "npm:@ryan_nookpi/pi-extension-subagent", command: "subagent", category: "development", icon: "person.2",
    title: "extensions.curated.subagent.title", description: "extensions.curated.subagent.description", useCases: ["hub.plugins.useCase.subagent.1", "hub.plugins.useCase.subagent.2"] },
  { id: "clipboard", source: "npm:@ryan_nookpi/pi-extension-clipboard", command: "clipboard", category: "content", icon: "doc.on.clipboard",
    title: "extensions.curated.clipboard.title", description: "extensions.curated.clipboard.description", useCases: ["hub.plugins.useCase.clipboard.1", "hub.plugins.useCase.clipboard.2"] },
  { id: "cross-agent", source: "npm:@ryan_nookpi/pi-extension-cross-agent", command: "cross-agent", category: "development", icon: "arrow.triangle.branch",
    title: "extensions.curated.crossAgent.title", description: "extensions.curated.crossAgent.description", useCases: ["hub.plugins.useCase.crossAgent.1", "hub.plugins.useCase.crossAgent.2"] },
  { id: "claude-hooks-bridge", source: "npm:@ryan_nookpi/pi-extension-claude-hooks-bridge", command: "claude-hooks-bridge", category: "development", icon: "link",
    title: "extensions.curated.claudeHooksBridge.title", description: "extensions.curated.claudeHooksBridge.description", useCases: ["hub.plugins.useCase.claudeHooksBridge.1", "hub.plugins.useCase.claudeHooksBridge.2"] },
  { id: "web-access", source: "npm:@ryan_nookpi/pi-extension-web-access", command: "web_search", category: "research", icon: "globe", checksDuplicates: true, setup: "extensions.curated.webAccess.setup",
    title: "extensions.curated.webAccess.title", description: "extensions.curated.webAccess.description", useCases: ["hub.plugins.useCase.webAccess.1", "hub.plugins.useCase.webAccess.2"] },
  { id: "vcc-ko", source: "npm:@ryan_nookpi/pi-extension-vcc-ko", command: "session_recall", category: "taskManagement", icon: "archivebox", checksDuplicates: true,
    title: "extensions.curated.vccKo.title", description: "extensions.curated.vccKo.description", useCases: ["hub.plugins.useCase.vccKo.1", "hub.plugins.useCase.vccKo.2"] },
  { id: "bash-async", source: "npm:@ryan_nookpi/pi-extension-bash-async", command: "bash_async", category: "development", icon: "hourglass",
    title: "extensions.curated.bashAsync.title", description: "extensions.curated.bashAsync.description", useCases: ["hub.plugins.useCase.enhancedBash.1", "hub.plugins.useCase.enhancedBash.2"] },
  { id: "enhanced-bash", source: "npm:@ryan_nookpi/pi-extension-enhanced-bash", command: "bash", category: "development", icon: "hourglass", checksDuplicates: true, replaces: ["npm:@ryan_nookpi/pi-extension-bash-async"],
    title: "extensions.curated.enhancedBash.title", description: "extensions.curated.enhancedBash.description", useCases: ["hub.plugins.useCase.enhancedBash.1", "hub.plugins.useCase.enhancedBash.2"] },
  { id: "skill-creator", source: "npm:@ryan_nookpi/pi-skill-skill-creator", command: "/skill:skill-creator", category: "development", icon: "wand.and.stars", checksDuplicates: true, setup: "extensions.curated.skillCreator.setup",
    title: "extensions.curated.skillCreator.title", description: "extensions.curated.skillCreator.description", useCases: ["hub.plugins.useCase.skillCreator.1", "hub.plugins.useCase.skillCreator.2"] },
  { id: "excalidraw", source: "npm:@ryan_nookpi/pi-skill-excalidraw", command: "/skill:excalidraw", category: "content", icon: "scribble.variable", checksDuplicates: true, setup: "extensions.curated.excalidraw.setup",
    title: "extensions.curated.excalidraw.title", description: "extensions.curated.excalidraw.description", useCases: ["hub.plugins.useCase.excalidraw.1", "hub.plugins.useCase.excalidraw.2"] },
  { id: "tmux-terminal", source: "npm:@ryan_nookpi/pi-skill-tmux-terminal", command: "/skill:tmux-terminal", category: "development", icon: "apple.terminal", checksDuplicates: true, setup: "extensions.curated.tmuxTerminal.setup",
    title: "extensions.curated.tmuxTerminal.title", description: "extensions.curated.tmuxTerminal.description", useCases: ["hub.plugins.useCase.tmuxTerminal.1", "hub.plugins.useCase.tmuxTerminal.2"] },
  { id: "chrome-cdp", source: "npm:@ryan_nookpi/pi-skill-chrome-cdp", command: "/skill:chrome-cdp", category: "development", icon: "safari", checksDuplicates: true, setup: "extensions.curated.chromeCDP.setup",
    title: "extensions.curated.chromeCDP.title", description: "extensions.curated.chromeCDP.description", useCases: ["hub.plugins.useCase.chromeCDP.1", "hub.plugins.useCase.chromeCDP.2"] },
  { id: "a4", source: "npm:@ryan_nookpi/pi-skill-a4", command: "/skill:a4", category: "content", icon: "doc.richtext", checksDuplicates: true, setup: "extensions.curated.a4.setup",
    title: "extensions.curated.a4.title", description: "extensions.curated.a4.description", useCases: ["hub.plugins.useCase.a4.1", "hub.plugins.useCase.a4.2"] },
  { id: "hairline", source: "npm:@ryan_nookpi/pi-skill-hairline", command: "/skill:hairline", category: "content", icon: "cube.transparent", checksDuplicates: true,
    title: "extensions.curated.hairline.title", description: "extensions.curated.hairline.description", useCases: ["hub.plugins.useCase.hairline.1", "hub.plugins.useCase.hairline.2"] },
  { id: "rigorous-engineering-ko", source: "npm:@ryan_nookpi/pi-skill-rigorous-engineering-ko", command: "/skill:engineering-principles /skill:bug-fix /skill:refactor /skill:perf /skill:architect /skill:blast-radius", category: "development", icon: "checkmark.seal", checksDuplicates: true, edition: { family: "rigorous-engineering", language: "ko" },
    title: "extensions.curated.rigorousEngineeringKo.title", description: "extensions.curated.rigorousEngineering.description", useCases: ["hub.plugins.useCase.rigorousEngineering.1", "hub.plugins.useCase.rigorousEngineering.2"] },
  { id: "rigorous-engineering-en", source: "npm:@ryan_nookpi/pi-skill-rigorous-engineering-en", command: "/skill:engineering-principles /skill:bug-fix /skill:refactor /skill:perf /skill:architect /skill:blast-radius", category: "development", icon: "checkmark.seal", checksDuplicates: true, edition: { family: "rigorous-engineering", language: "en" },
    title: "extensions.curated.rigorousEngineeringEn.title", description: "extensions.curated.rigorousEngineering.description", useCases: ["hub.plugins.useCase.rigorousEngineering.1", "hub.plugins.useCase.rigorousEngineering.2"] },];

export type BundledKind = "extension" | "skill" | "feature";
type BundledCopy = Omit<CatalogPlugin, "id" | "source" | "kind" | "provider"> & { /** Its description names the main agent. */ namesAgent?: boolean };
const OFFICE_SETUP = "status.extensions.office.setup";

/** What ships with Picky, by folder name. Without a bundle in this build the Host reports none, and it is not listed. */
export const BUNDLED: Readonly<Record<string, BundledCopy>> = {
  "picky-handoff": { command: "/handoff-to-picky", category: "taskManagement", icon: "arrow.up.forward.app", title: "status.extensions.pickyHandoff.title", description: "status.extensions.pickyHandoff.description", useCases: ["hub.plugins.useCase.pickyHandoff.1", "hub.plugins.useCase.pickyHandoff.2"] },
  "picky-cli": { command: "/skill:picky-cli", category: "taskManagement", icon: "terminal", title: "status.extensions.pickyCLI.title", description: "status.extensions.pickyCLI.description", useCases: ["hub.plugins.useCase.pickyCLI.1", "hub.plugins.useCase.pickyCLI.2"] },
  "picky-device": { command: "/skill:picky-device", category: "taskManagement", icon: "cursorarrow.click", namesAgent: true, title: "status.extensions.pickyDevice.title", description: "status.extensions.pickyDevice.description", useCases: ["hub.plugins.useCase.pickyDevice.1", "hub.plugins.useCase.pickyDevice.2"] },
  "picky-chrome": { command: "/skill:picky-chrome", category: "taskManagement", icon: "globe", namesAgent: true, title: "status.extensions.pickyChrome.title", description: "status.extensions.pickyChrome.description", useCases: ["hub.plugins.useCase.pickyChrome.1", "hub.plugins.useCase.pickyChrome.2"] },
  "picky-ui-customise": { command: "/skill:picky-ui-customise", category: "taskManagement", icon: "paintpalette", namesAgent: true, title: "status.extensions.pickyUICustomise.title", description: "status.extensions.pickyUICustomise.description", useCases: ["hub.plugins.useCase.pickyUICustomise.1", "hub.plugins.useCase.pickyUICustomise.2"] },
  "picky-pdf": { command: "/skill:picky-pdf", category: "content", icon: "doc.text", setup: OFFICE_SETUP, title: "status.extensions.picky-pdf.title", description: "status.extensions.picky-pdf.description", useCases: ["hub.plugins.useCase.picky-pdf.1", "hub.plugins.useCase.picky-pdf.2"] },
  "picky-spreadsheets": { command: "/skill:picky-spreadsheets", category: "content", icon: "tablecells", setup: OFFICE_SETUP, title: "status.extensions.picky-spreadsheets.title", description: "status.extensions.picky-spreadsheets.description", useCases: ["hub.plugins.useCase.picky-spreadsheets.1", "hub.plugins.useCase.picky-spreadsheets.2"] },
  "picky-presentations": { command: "/skill:picky-presentations", category: "content", icon: "rectangle.on.rectangle", setup: OFFICE_SETUP, title: "status.extensions.picky-presentations.title", description: "status.extensions.picky-presentations.description", useCases: ["hub.plugins.useCase.picky-presentations.1", "hub.plugins.useCase.picky-presentations.2"] },
  "picky-documents": { command: "/skill:picky-documents", category: "content", icon: "doc.richtext", setup: OFFICE_SETUP, title: "status.extensions.picky-documents.title", description: "status.extensions.picky-documents.description", useCases: ["hub.plugins.useCase.picky-documents.1", "hub.plugins.useCase.picky-documents.2"] },
  "picky-template-creator": { command: "/skill:picky-template-creator", category: "content", icon: "doc.on.doc", setup: "status.extensions.picky-template-creator.setup", title: "status.extensions.picky-template-creator.title", description: "status.extensions.picky-template-creator.description", useCases: ["hub.plugins.useCase.picky-template-creator.1", "hub.plugins.useCase.picky-template-creator.2"] },
  "picky-visualize": { command: "/skill:picky-visualize", category: "content", icon: "chart.bar", setup: "status.extensions.picky-visualize.setup", title: "status.extensions.picky-visualize.title", description: "status.extensions.picky-visualize.description", useCases: ["hub.plugins.useCase.picky-visualize.1", "hub.plugins.useCase.picky-visualize.2"] },
  "picky-auto-delivery": { command: "", category: "taskManagement", icon: "signpost.right.and.left", title: "status.extensions.pickyAutoDelivery.title", description: "status.extensions.pickyAutoDelivery.description", useCases: ["hub.plugins.useCase.pickyAutoDelivery.1", "hub.plugins.useCase.pickyAutoDelivery.2"] },
};
export const BUNDLED_ORDER: readonly string[] = Object.keys(BUNDLED);

export const bundledPlugin = (name: string, kind: BundledKind): CatalogPlugin => {
  const { namesAgent: _, ...copy } = BUNDLED[name] ?? BUNDLED["picky-cli"]!;
  return { ...copy, id: name, source: `bundled:${kind}:${name}`, kind: kind === "skill" ? "skill" : "extension", provider: "Picky" };
};

/** Installed with subagents and managed as a part of them, so never offered as cards. */
export const SUBAGENT_SKILLS: readonly string[] = ["self-healing", "stress-interview", "dynamic-workflow"];

/** The dashboard's pool, in order. */
export const RECOMMENDED_POOL: readonly string[] = ["web-access", "excalidraw", "vcc-ko", "clipboard"];
