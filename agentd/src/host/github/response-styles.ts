/**
 * The "대응 방식" (response styles) of the GitHub connector (docs/github-connector-plan.md, "대응 방식"): the instruction a Pickle
 * receives after Picky's own header when a pull request's activity is handed to it. Pure: the stored rows and the language go in,
 * the styles the clients draw come out. The Host's follow store keeps the rows; the follow service sequences the commands.
 *
 * Three built-in styles always exist ("ask", "act", and "actAndMerge"). Their name and instruction are editable; while a field is unedited it is the
 * default text of the language the app last told the Host (English when it never did). Custom styles are created, edited, and
 * deleted by the user. Boundaries ("never merge") are not code: they live in the instruction text, and the user owns it.
 */

export type BuiltInStyleId = "ask" | "act" | "actAndMerge";
export type StyleLanguage = "ko" | "en";

export const BUILT_IN_STYLE_IDS: readonly BuiltInStyleId[] = ["ask", "act", "actAndMerge"];
export const DEFAULT_STYLE_ID: BuiltInStyleId = "ask";
export const STYLE_NAME_MAX = 40;
export const STYLE_INSTRUCTION_MAX = 2000;
export const NOTE_MAX = 500;

/**
 * Every limit above counts UTF-16 code units, which is what JavaScript's `string.length` and zod's `.max()` count (and what Swift's
 * `utf16.count` gives): the wire schema and these checks must agree, so an emoji is two units everywhere, not one here and two there.
 */

/** What the Host keeps for a style. A built-in has a row only while one of its fields is edited; an absent field is the default. */
export interface StoredResponseStyle {
  id: string;
  builtIn?: BuiltInStyleId;
  name?: string;
  instruction?: string;
}

/** What the clients draw. */
export interface ResponseStyle {
  id: string;
  name: string;
  instruction: string;
  builtIn?: BuiltInStyleId;
  isDefault: boolean;
  /** A built-in whose name or instruction is not the default text: "기본값으로 되돌리기" is offered. Present only when true. */
  edited?: true;
}

/** The boundary of the style that may merge: everything in `BOUNDARY` but the merge. */
const BOUNDARY_BUT_MERGE: Record<StyleLanguage, string> = {
  ko: "PR을 닫거나 force push나 기준 브랜치 변경을 하지 마세요. 리뷰 대화를 해결 처리하지 마세요. 설계 결정이 필요하거나 이 PR 밖의 작업을 요구하면 코드를 바꾸지 말고 사용자에게 물어보세요.",
  en: "Never close the pull request, force-push, or change its base branch. Do not resolve review threads. If a review needs a design decision or asks for work outside this pull request, ask the user instead of changing code.",
};

const MERGE_RULE: Record<StyleLanguage, string> = {
  ko: "승인이 있고, CI가 모두 통과했고, 변경을 요청한 리뷰가 남아 있지 않고, gh로 확인한 병합 상태(mergeStateStatus)가 CLEAN일 때만 저장소의 기본 병합 방식으로 PR을 병합하세요. 그 밖에는 병합하지 마세요.",
  en: "Merge the pull request with the repository's default merge method only when it has an approval, every CI check passed, no review still requests changes, and gh reports its merge state (mergeStateStatus) as CLEAN. Otherwise do not merge.",
};

const BOUNDARY: Record<StyleLanguage, string> = {
  ko: "PR을 병합하거나 닫지 말고, force push나 기준 브랜치 변경도 하지 마세요. 리뷰 대화를 해결 처리하지 마세요. 설계 결정이 필요하거나 이 PR 밖의 작업을 요구하면 코드를 바꾸지 말고 사용자에게 물어보세요.",
  en: "Never merge the pull request, close it, force-push, or change its base branch. Do not resolve review threads. If a review needs a design decision or asks for work outside this pull request, ask the user instead of changing code.",
};

/** The built-in styles' text, as the mockup drew it in Korean and as `pr-handoff-message.ts` wrote it in English before styles existed. */
export const BUILT_IN_DEFAULTS: Record<BuiltInStyleId, Record<StyleLanguage, { name: string; instruction: string }>> = {
  ask: {
    ko: {
      name: "물어보고 대응",
      instruction: `리뷰와 코멘트를 읽은 뒤, 코드를 고치기 전에 ask_user_question으로 어떻게 대응할지 사용자에게 물어보세요. ${BOUNDARY.ko}`,
    },
    en: {
      name: "Ask first",
      instruction: `Read it, then ask the user how to respond with ask_user_question before you change any code. ${BOUNDARY.en}`,
    },
  },
  act: {
    ko: {
      name: "알아서 대응",
      instruction: `이 PR의 리뷰, CI, 병합 충돌 범위 안에서 처리하세요. 요청받은 내용을 고치고, 커밋하고, push하고, 고친 대화에는 답글을 남기고, 변경을 요청했거나 코멘트를 남긴 리뷰어에게만 리뷰를 다시 요청하세요. 이미 승인한 리뷰어에게는 다시 요청하지 마세요. 기준 브랜치와 충돌하면 기준 브랜치를 이 브랜치에 merge해서 충돌을 풀고 push하세요. ${BOUNDARY.ko}`,
    },
    en: {
      name: "Act on its own",
      instruction: `Handle it inside this pull request's review, CI, and merge-conflict scope: fix what is asked, commit, push, reply on the threads you fixed, and re-request review only from reviewers who requested changes or left comments. Never re-request review from a reviewer who already approved. If it conflicts with the base branch, merge the base branch into this branch, resolve the conflicts, and push. ${BOUNDARY.en}`,
    },
  },
  actAndMerge: {
    ko: {
      name: "알아서 대응하고 병합",
      instruction: `이 PR의 리뷰, CI, 병합 충돌 범위 안에서 처리하세요. 요청받은 내용을 고치고, 커밋하고, push하고, 고친 대화에는 답글을 남기고, 변경을 요청했거나 코멘트를 남긴 리뷰어에게만 리뷰를 다시 요청하세요. 이미 승인한 리뷰어에게는 다시 요청하지 마세요. 기준 브랜치와 충돌하면 기준 브랜치를 이 브랜치에 merge해서 충돌을 풀고 push하세요. ${MERGE_RULE.ko} ${BOUNDARY_BUT_MERGE.ko}`,
    },
    en: {
      name: "Act and merge",
      instruction: `Handle it inside this pull request's review, CI, and merge-conflict scope: fix what is asked, commit, push, reply on the threads you fixed, and re-request review only from reviewers who requested changes or left comments. Never re-request review from a reviewer who already approved. If it conflicts with the base branch, merge the base branch into this branch, resolve the conflicts, and push. ${MERGE_RULE.en} ${BOUNDARY_BUT_MERGE.en}`,
    },
  },
};

export function isBuiltInStyleId(id: string): id is BuiltInStyleId {
  return (BUILT_IN_STYLE_IDS as readonly string[]).includes(id);
}

/** The styles in the order the clients list them: the two built-ins, then the custom ones in the order they were made. */
export function resolveStyles(rows: readonly StoredResponseStyle[], defaultStyleId: string, language: StyleLanguage): ResponseStyle[] {
  const styles: ResponseStyle[] = [];
  for (const builtIn of BUILT_IN_STYLE_IDS) {
    const row = rows.find((entry) => entry.id === builtIn);
    const text = BUILT_IN_DEFAULTS[builtIn][language];
    const name = row?.name ?? text.name;
    const instruction = row?.instruction ?? text.instruction;
    const edited = name !== text.name || instruction !== text.instruction;
    styles.push({ id: builtIn, name, instruction, builtIn, isDefault: false, ...(edited ? { edited: true as const } : {}) });
  }
  for (const row of rows) {
    if (isBuiltInStyleId(row.id) || row.name === undefined || row.instruction === undefined) continue;
    styles.push({ id: row.id, name: row.name, instruction: row.instruction, isDefault: false });
  }
  const effectiveDefault = styles.some((style) => style.id === defaultStyleId) ? defaultStyleId : DEFAULT_STYLE_ID;
  return styles.map((style) => (style.id === effectiveDefault ? { ...style, isDefault: true } : style));
}

export function defaultOf(styles: readonly ResponseStyle[]): ResponseStyle {
  return styles.find((style) => style.isDefault) ?? (styles[0] as ResponseStyle);
}

/** The style with this id, or the default when there is none (a deleted style, or a pull request that never chose one). */
export function styleOrDefault(styles: readonly ResponseStyle[], id: string | undefined): ResponseStyle {
  return (id === undefined ? undefined : styles.find((style) => style.id === id)) ?? defaultOf(styles);
}

export class StyleInvalid extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StyleInvalid";
  }
}

/** The name or the instruction as it is stored: trimmed, and within the limits the card shows. */
export function cleanName(text: string): string {
  const name = text.trim();
  if (name.length < 1 || name.length > STYLE_NAME_MAX) throw new StyleInvalid(`A response style's name is 1 to ${STYLE_NAME_MAX} characters (UTF-16 units).`);
  return name;
}

export function cleanInstruction(text: string): string {
  const instruction = text.trim();
  if (instruction.length < 1 || instruction.length > STYLE_INSTRUCTION_MAX) throw new StyleInvalid(`A response style's instruction is 1 to ${STYLE_INSTRUCTION_MAX} characters (UTF-16 units).`);
  return instruction;
}

/** A pull request's own note: empty clears it. */
export function cleanNote(text: string): string | undefined {
  const note = text.trim();
  if (note.length > NOTE_MAX) throw new StyleInvalid(`A pull request's note is at most ${NOTE_MAX} characters (UTF-16 units).`);
  return note === "" ? undefined : note;
}

export function nameTaken(styles: readonly ResponseStyle[], name: string, exceptId: string | undefined): boolean {
  const key = name.toLocaleLowerCase();
  return styles.some((style) => style.id !== exceptId && style.name.toLocaleLowerCase() === key);
}

/**
 * The row to store after the user saved a built-in with this name and instruction. A field equal to the language's default text is
 * stored as no override, so the style keeps following the language until the user really writes something.
 */
export function builtInRow(id: BuiltInStyleId, name: string, instruction: string, language: StyleLanguage): StoredResponseStyle | undefined {
  const text = BUILT_IN_DEFAULTS[id][language];
  const row: StoredResponseStyle = { id, builtIn: id };
  if (name !== text.name) row.name = name;
  if (instruction !== text.instruction) row.instruction = instruction;
  return row.name === undefined && row.instruction === undefined ? undefined : row;
}
