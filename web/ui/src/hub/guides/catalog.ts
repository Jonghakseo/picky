/**
 * The guides and update notes that ship with the app (`PickyHubGuideCatalog`, Picky/Resources/hub-guides.json). Data that cannot be
 * read gives an empty list, and the page its empty state.
 */
import { currentLocale } from "../../i18n";

export interface LocalizedText {
  en: string;
  ko: string;
}
export const GUIDE_LEVELS = ["starter", "beginner", "intermediate", "advanced"] as const;
export type GuideLevel = (typeof GUIDE_LEVELS)[number];
export interface GuideStep {
  /** File names, by language: pictures show the app in that language. */
  media: LocalizedText;
  caption: LocalizedText;
}
export interface Guide {
  id: string;
  kind: "guide" | "update";
  title: LocalizedText;
  summary: LocalizedText;
  level?: GuideLevel;
  /** `yyyy-MM-dd`. */
  publishedOn: string;
  steps: GuideStep[];
}

export const localized = (text: LocalizedText): string => text[currentLocale()];
export const coverOf = ({ steps }: Guide): string | undefined => steps[0] && localized(steps[0].media);

const isText = (value: any): value is LocalizedText => typeof value?.en === "string" && typeof value.ko === "string";
const isGuide = (value: any): value is Guide =>
  typeof value?.id === "string" && (value.kind === "guide" || value.kind === "update") && isText(value.title) && isText(value.summary) && typeof value.publishedOn === "string"
  && (value.level === undefined || GUIDE_LEVELS.includes(value.level)) && Array.isArray(value.steps) && value.steps.every((step: any) => isText(step?.media) && isText(step.caption));

/** Updates first, the newest on top; then guides from the first level to the last in their own order, so a level reads as a sequence. */
export function readGuides(json: string): Guide[] {
  let entries: unknown;
  try { entries = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(entries) || !entries.every(isGuide)) return [];
  const rank = ({ kind, level }: Guide): number => (kind === "update" ? -1 : level ? GUIDE_LEVELS.indexOf(level) : GUIDE_LEVELS.length);
  const byText = (one: string, other: string): number => (one < other ? -1 : one > other ? 1 : 0);
  return entries.filter(({ steps }) => steps.length > 0).sort((one, other) => rank(one) - rank(other) || (one.kind === "update" ? byText(other.publishedOn, one.publishedOn) || byText(one.id, other.id) : 0));
}

const LEVEL_KEY: Record<GuideLevel, string> = { starter: "hub.guides.level.starter", beginner: "hub.guides.level.beginner", intermediate: "hub.guides.level.intermediate", advanced: "hub.guides.level.advanced" };

export interface GuideSection {
  id: string;
  /** Absent for guides without a level, which must not pass for updates. */
  titleKey?: string;
  guides: Guide[];
}
export function guideSections(guides: readonly Guide[]): GuideSection[] {
  const sections: GuideSection[] = [
    { id: "updates", titleKey: "hub.guides.section.updates", guides: guides.filter(({ kind }) => kind === "update") },
    ...GUIDE_LEVELS.map((level) => ({ id: level, titleKey: LEVEL_KEY[level], guides: guides.filter((guide) => guide.kind === "guide" && guide.level === level) })),
    { id: "guides", guides: guides.filter(({ kind, level }) => kind === "guide" && level === undefined) },
  ];
  return sections.filter((section) => section.guides.length > 0);
}
