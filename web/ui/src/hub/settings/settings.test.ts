/** The Settings page's rules (`PickyMainAgentNameEditorTests`, `PickyShortcutSpecTests`, `PickyVoiceSettingsGroqTests` and the views' own). */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CoreSettingsValues } from "@src/features/core-settings/schema";
import { beforeAll, describe, expect, it } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import windowsStrings from "../../../i18n/windows/strings.json";
import { overrideStrings, setLocale, t } from "../../i18n";
import { accountName, accountRow, meters, namePlaceholder, providerActions, providerNotices, PROVIDER, resetText, signOutQuestion, statusWord, type Account, type ProviderState } from "./model/accounts";
import { backgroundHostRow, type BackgroundHostState } from "./model/background-host";
import { bubbleMetrics, bubbleParagraphs, BUBBLE_SIZES } from "./model/bubble-preview";
import { draftChanges, failureWithPath, secretField, withChanges } from "./model/changes";
import { NO_DRAFT, reduceDraft } from "./model/draft";
import { firstVoice, localeOptions, voiceLocale, voiceOptions, type EdgeVoice } from "./model/edge-voices";
import { failureText } from "./model/failure";
import { leadOptions, normalizedInstructions, transcriberOptions } from "./model/meetings";
import { automaticTitles, bundleOptions, bundlePatch, BUNDLES, currentBundle, followTitle, lacksFastMode, modelOptions, thinkingTitle, THINKING_LEVELS, withTier } from "./model/models";
import { nameErrorText, nameView, normalizeName, openName, reduceName, type IdentityState } from "./model/name-editor";
import { cutMiddle } from "./model/paths";
import { permissionView } from "./model/permissions";
import { conflicts, isUsable, keyCaps, shortcutRefusal, type Shortcut } from "./model/shortcuts";
import { BUILTIN_TOOLS, chromeAnswerOptions, contentScaleOptions, appScaleOptions, enabledToolCount, showsDeviceControl, withTool } from "./model/tools";
import type { AppSettings } from "./model/types";
import { connectionText, currentCheck, GROQ_LANGUAGES, groqLanguageTitle, groqModel, offersVocabulary, providerName, showsKeyGuide, STT_FIELDS, STT_PROVIDERS, TTS_FIELDS, TTS_PROVIDERS, ttsParts } from "./model/voice";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

const contract = (file: string): string => readFileSync(path.join(process.cwd(), "../contracts", file), "utf8");
const titles = (options: readonly { title: string }[]): string[] => options.map(({ title }) => title);

describe("saving", () => {
  const edit = (field: string, value: string, saved: string | undefined) => ({ type: "edit", field, value, saved }) as const;

  // parity: P10-003, P10-004, P10-005
  it("offers Save with the first change, takes it back with the saved text, and notes each save", () => {
    const typed = reduceDraft(NO_DRAFT, edit("piBinaryPath", "/a", ""));
    expect(typed.status).toBe("dirty");
    expect(reduceDraft(typed, edit("piBinaryPath", "", ""))).toEqual(NO_DRAFT);
    const saved = reduceDraft(typed, { type: "saved", sent: typed.edits });
    expect(saved).toEqual({ edits: {}, status: "saved", saves: 1 });
    // A second save within the note's time starts it over.
    expect(reduceDraft(saved, { type: "saved", sent: {} })).toMatchObject({ status: "saved", saves: 2 });
    expect(reduceDraft(saved, { type: "noteEnded" }).status).toBe("idle");
  });

  // parity: P10-006, P10-007, P10-074, P20-087, P19-231
  it("keeps newer text, a refused text and a key the key store did not take", () => {
    const first = reduceDraft(NO_DRAFT, edit("sttVocabulary", "Picky", ""));
    const newer = reduceDraft(first, edit("sttVocabulary", "Picky, Pickle", ""));
    expect(reduceDraft(newer, { type: "saved", sent: first.edits })).toEqual({ edits: { sttVocabulary: "Picky, Pickle" }, status: "dirty", saves: 0 });
    expect(reduceDraft(first, { type: "failed" })).toEqual(first);
    const key = secretField("GROQ_STT_API_KEY");
    const both = reduceDraft(first, edit(key, " gsk_1 ", undefined));
    expect(reduceDraft(both, { type: "saved", sent: both.edits, refused: [key] })).toMatchObject({ edits: { [key]: " gsk_1 " }, status: "dirty" });
    // The key never travels with the settings.
    expect(draftChanges({ ...both.edits, "pickleAgent.defaultCwd": "~/w" })).toEqual({
      app: [{ path: ["sttVocabulary"], value: "Picky" }], core: { "pickleAgent.defaultCwd": "~/w" }, secrets: [{ field: key, account: "GROQ_STT_API_KEY", key: "gsk_1" }],
    });
  });

  // parity: P10-002
  it("shows a change before the Host has answered and leaves its neighbours alone", () => {
    const app = { cursor: { showPiCursor: true, enableIdleAnimations: true }, appLanguage: "ko" } as unknown as AppSettings;
    expect(withChanges(app, [{ path: ["cursor", "showPiCursor"], value: false }])).toEqual({ cursor: { showPiCursor: false, enableIdleAnimations: true }, appLanguage: "ko" });
    expect(app.cursor.showPiCursor).toBe(true);
  });

  // parity: P10-006
  it("names the folder that was refused, also when the Host only sent a code", () => {
    expect(failureText(failureWithPath({ code: "appSettingsInvalidMainFolder" }, { mainAgentCwd: "/nope" }))).toMatch(/not a folder: \/nope$/);
    expect(failureText({ code: "unavailable", detail: "disk full" })).toBe("disk full");
  });
});

describe("the main agent's name", () => {
  const identity = (part: Partial<IdentityState> = {}): IdentityState => ({ name: "Picky", canEdit: true, needsSetup: false, loadFailed: false, sync: "synchronized", ...part });
  const typed = (text: string, name = "Picky") => reduceName(openName(name), { type: "typed", text });

  // parity: P10-046, P23-098, P23-099, P23-100, P23-101
  it("follows the shared cases of the Mac and the daemon", () => {
    const { cases } = JSON.parse(contract("main-agent-name/cases.json")) as { cases: { label: string; input: string; normalized?: string; error?: string }[] };
    expect(cases.length).toBeGreaterThan(10);
    for (const { label, input, normalized, error } of cases) expect(normalizeName(input), label).toEqual(normalized === undefined ? { error } : { name: normalized });
  });

  // parity: P23-100
  it("says what is wrong with a name", () => {
    expect((["empty", "tooLong", "invalidCharacters", "tooLarge"] as const).map(nameErrorText)).toEqual(["Enter a name.", "Use 24 characters or fewer.", "Remove line breaks and hidden control characters.", "This name exceeds the storage limit. Use a shorter name."]);
  });

  // parity: P10-045, P10-046, P10-050, P23-105
  it("shows Save, a reason and Reset only when they apply", () => {
    expect(nameView(openName("Picky"), identity())).toEqual({ isDirty: false, isInvalid: false, canSave: false, canReset: false });
    expect(nameView(openName("Lumi"), identity({ name: "Lumi" })).canReset).toBe(true);
    expect(nameView(typed("Lumi"), identity())).toMatchObject({ isDirty: true, canSave: true });
    expect(nameView(typed("  "), identity())).toMatchObject({ isInvalid: true, canSave: false, status: { tone: "error" } });
    expect(nameView(typed("Lumi"), identity({ canEdit: false })).canSave).toBe(false);
  });

  // parity: P10-052, P23-103
  it("lets first-run setup confirm the name as it is", () => {
    expect(nameView(openName("Picky"), identity({ needsSetup: true })).canSave).toBe(true);
  });

  // parity: P10-048, P23-109, P23-106
  it("keeps what was typed or cancelled during a save and claims nothing for it", () => {
    const sent = reduceName(typed("Lumi"), { type: "saving" });
    const newer = reduceName(reduceName(sent, { type: "typed", text: "Lumina" }), { type: "saveEnded", revision: sent.revision, name: "Lumi", result: { ok: true } });
    expect(newer).toMatchObject({ text: "Lumina", isSaving: false, didSave: false });
    expect(reduceName(newer, { type: "nameChanged", name: "Lumi" }).text).toBe("Lumina");
    expect(reduceName(openName("Picky"), { type: "nameChanged", name: "Lumi" }).text).toBe("Lumi");
  });

  // parity: P10-049
  it("says one thing at a time: the input, the failed save, the agent, then the save", () => {
    const status = (draft: Parameters<typeof nameView>[0], part: Partial<IdentityState> = {}) => nameView(draft, identity(part)).status;
    const ended = (result: { ok: true } | { ok: false; detail?: string }) => { const draft = typed("Lumi"); return reduceName(draft, { type: "saveEnded", revision: draft.revision, name: "Lumi", result }); };
    expect(status(ended({ ok: false, detail: "Disk full." }), { sync: "failed" })?.text).toBe("Could not save the name. Try again. Disk full.");
    expect(status(ended({ ok: true }), { name: "Lumi", sync: "failed" })).toMatchObject({ tone: "warning", action: "retrySync" });
    expect(status(ended({ ok: true }), { name: "Lumi", sync: "pending" })?.tone).toBe("neutral");
    expect(status(ended({ ok: true }), { name: "Lumi" })).toEqual({ tone: "success", text: "Name saved." });
  });
});

describe("models", () => {
  const core = (part: Partial<CoreSettingsValues> = {}): CoreSettingsValues => ({ ...bundlePatch("automatic"), ...part }) as CoreSettingsValues;

  // parity: P10-054, P19-205
  it("reads a preset back from its choices, and anything else as custom", () => {
    for (const bundle of BUNDLES) expect(currentBundle(core(bundlePatch(bundle)))).toBe(bundle);
    // An unset meeting notes model runs the fast level's model, so nothing differs.
    expect(currentBundle(core({ ...bundlePatch("claudeSubscription"), "meetingNotes.model": "" }))).toBe("claudeSubscription");
    expect(currentBundle(core({ "mainAgent.model": "openai/x" }))).toBe("custom");
    for (const change of [{ "pickleAgent.model": "openai/x" }, { "meetingNotes.model": "openai/x" }, { "mainAgent.thinkingLevel": "high" }, { "pickleAgent.thinkingLevel": "high" }, { "mainAgent.taskModelPresets": withTier({}, "balanced", { model: "openai/x" }) }, { "mainAgent.taskModelPresets": withTier({}, "powerful", { thinking: "max" }) }]) expect(currentBundle(core(change as Partial<CoreSettingsValues>)), JSON.stringify(change)).toBe("custom");
    expect(bundlePatch("custom")).toBeUndefined();
    expect(titles(bundleOptions("automatic"))).toHaveLength(3);
    expect(titles(bundleOptions("custom"))).toHaveLength(4);
  });

  // parity: P19-204
  it("sets with a preset the same models as the daemon does for a first account", () => {
    const { claudeSubscription, openAISubscription } = JSON.parse(contract("core-settings/model-bundles.json")) as Record<string, unknown>;
    expect([bundlePatch("claudeSubscription"), bundlePatch("openAISubscription")]).toEqual([claudeSubscription, openAISubscription]);
    expect(bundlePatch("automatic")).toEqual({ "mainAgent.model": "", "mainAgent.thinkingLevel": "off", "pickleAgent.model": "", "pickleAgent.thinkingLevel": "automatic", "mainAgent.taskModelPresets": {}, "meetingNotes.model": "" });
  });

  // parity: P20-018, P20-019
  it("names the thinking levels in order, and automatic for new Pickles as Pi's default", () => {
    expect(THINKING_LEVELS.map(thinkingTitle)).toEqual(["Off", "Minimal", "Low", "Medium", "High", "Extra High", "Maximum"]);
    expect(thinkingTitle("automatic")).toBe("Automatic (Pi default)");
  });

  // parity: P10-056, P10-058
  it("keeps a saved model that is no longer listed, and turns fast mode off only for a model known to lack it", () => {
    const options = [{ pattern: "a/one", name: "One", supportsFastMode: false }, { pattern: "a/two", name: "Two" }];
    expect(titles(modelOptions(options, "a/gone", "Automatic"))).toEqual(["Automatic", "Saved: a/gone", "One", "Two"]);
    expect(titles(modelOptions(options, "a/one", "Automatic"))).toEqual(["Automatic", "One", "Two"]);
    expect(["a/one", "a/two", "a/gone", ""].map((model) => lacksFastMode(options, model))).toEqual([true, false, false, false]);
  });

  // parity: P10-059, P20-023, P23-132, P20-024
  it("changes one choice of a Task level and forgets a level with none", () => {
    const one = withTier({}, "fast", { model: "openai/gpt/mini" });
    expect(one).toEqual({ fast: { model: { provider: "openai", id: "gpt/mini" } } });
    // Without a provider or without an id it is no model: the level stays automatic.
    for (const pattern of ["gpt-5", "/gpt-5", "openai/", "/"]) expect(withTier({}, "fast", { model: pattern }), pattern).toEqual({});
    const both = withTier(one, "fast", { thinking: "high" });
    expect(both.fast).toEqual({ model: { provider: "openai", id: "gpt/mini" }, thinking: "high" });
    expect(withTier(withTier(both, "fast", { model: "" }), "fast", { thinking: undefined })).toEqual({});
    expect(automaticTitles({ fast: { model: "a/one", thinking: "low" } }, "fast").model).toBe("Automatic (a/one)");
  });

  // parity: P10-060
  it("says which level an unset background model follows, and its model when known", () => {
    expect(followTitle("memory.cleanupModel", {}, undefined)).toBe("Follow Balanced level");
    expect(followTitle("memory.cleanupModel", {}, { balanced: { model: "a/b" } })).toBe("Follow Balanced level (a/b)");
    expect(followTitle("meetingNotes.model", { fast: { model: { provider: "x", id: "y" } } }, { fast: { model: "a/b" } })).toBe("Follow Fast level (x/y)");
  });
});

describe("connected accounts", () => {
  const account = (id: string, part: Partial<Account> = {}): Account => ({ id, isActive: false, ...part });
  const state = (accounts: Account[], part: Partial<ProviderState> = {}): ProviderState => ({ status: { kind: "configured" }, accounts, ...part });
  const spent = { needsLogin: false, session: { usedPercent: 100, resetsAt: 5_400_000 } };

  // parity: P10-030, P10-039, P10-041, P19-107
  it("offers the buttons that fit the state", () => {
    expect(providerActions("openai-codex", state([], { status: { kind: "notConfigured" } }))).toEqual(["signInWithCode", "signIn"]);
    expect(providerActions("anthropic", state([], { status: { kind: "notConfigured" } }))).toEqual(["signIn"]);
    expect(providerActions("anthropic", state([], { status: { kind: "signingIn", method: "browser" } }))).toEqual(["cancel"]);
    expect(providerActions("openai-codex", state([account("1")]))).toEqual(["addWithCode", "add"]);
    expect(providerActions("anthropic", state([]))).toEqual(["reconnect", "disconnect"]);
  });

  // parity: P10-028, P19-103
  it("has a word for every status", () => {
    expect(statusWord({ kind: "configured", source: "API key" })).toEqual({ text: "Configured: API key", tone: "success" });
    const words = [{ kind: "signingIn", method: "browser" }, { kind: "signingIn", method: "deviceCode" }, { kind: "signingIn", method: "deviceCode", code: { userCode: "A", url: "b" } }] as const;
    expect(new Set(words.map((status) => statusWord(status).text)).size).toBe(3);
    expect((["checking", "notConfigured", "signingOut"] as const).map((kind) => statusWord({ kind }).text)).toEqual(["Checking…", "Not configured", "Disconnecting…"]);
  });

  // parity: P10-032, P10-037, P19-111, P22-246
  it("names an account by the user's name, the email, or its place", () => {
    const accounts = [account("1", { label: "a@b.c", name: "Work" }), account("2", { label: "d@e.f" }), account("3")];
    expect(accounts.map(({ id }) => accountName(accounts, id))).toEqual(["Work", "d@e.f", "Account 3"]);
    expect(accounts.map(({ id }) => namePlaceholder(accounts, id))).toEqual(["a@b.c", "d@e.f", "Account 3"]);
  });

  // parity: P10-032, P10-033, P10-034, P19-112
  it("switches only to a signed-in account while nothing else runs", () => {
    const accounts = [account("1", { isActive: true }), account("2"), account("3", { limits: { needsLogin: true } })];
    const rows = (part: Partial<ProviderState> = {}) => accounts.map((item) => accountRow("anthropic", item, state(accounts, part)).canSwitch);
    expect(rows()).toEqual([false, true, false]);
    expect(rows({ switchingTo: "2" })).toEqual([false, false, false]);
    expect(rows({ status: { kind: "signingIn", method: "browser" } })).toEqual([false, false, false]);
    expect(accountRow("anthropic", accounts[2]!, state(accounts)).showsSignInAgain).toBe(true);
    expect(accountRow("google-ai-ultra", accounts[1]!, state(accounts)).showsSignInAgain).toBe(true);
    expect(accountRow("anthropic", accounts[0]!, state([accounts[0]!]))).toMatchObject({ showsChoice: false, showsInUse: false });
  });

  // parity: P10-035
  it("draws limits as what is left or used, with the colour of what is left", () => {
    const limits = { needsLogin: false, session: { usedPercent: 38 }, weekly: { usedPercent: 70 }, models: [{ model: "Opus", usedPercent: 90 }] };
    expect(meters(limits, "remaining").map(({ text, tone }) => [text, tone])).toEqual([["62% left", "normal"], ["30% left", "warning"], ["10% left", "danger"]]);
    expect(meters(limits, "used").map(({ percent, tone }) => [percent, tone])).toEqual([[38, "normal"], [70, "warning"], [90, "danger"]]);
    expect(resetText(spent, 0)).toBe("Resets in 1h 30m");
    expect(resetText({ needsLogin: false, session: { usedPercent: 99 } }, 0)).toBeUndefined();
  });

  // parity: P22-247
  it("says when a sign-in renewed an account that was there, and nothing more for a new one", () => {
    const accounts = [account("1", { isActive: true }), account("2")];
    expect(providerNotices(state(accounts, { notice: { kind: "alreadyConnected", name: "d@e.f" } }))).toEqual([{ tone: "neutral", text: t("settings.oauth.account.alreadyConnected", "d@e.f") }]);
    expect(t("settings.oauth.account.alreadyConnected", "d@e.f")).toContain("d@e.f");
    expect(providerNotices(state(accounts))).toEqual([]);
  });

  // parity: P10-040, P10-038, P10-042
  it("warns about a spent account only when there is another, and says who takes over", () => {
    const active = account("1", { isActive: true, limits: spent });
    expect(providerNotices(state([active]))).toEqual([]);
    expect(providerNotices(state([active, account("2")])).map(({ tone }) => tone)).toEqual(["warning"]);
    expect(signOutQuestion([active, account("2")], "1")).toMatchObject({ title: "Disconnect Account 1?", message: expect.stringContaining("next one") });
    expect(signOutQuestion([active, account("2")], "2").message).not.toContain("next one");
    expect(PROVIDER["google-ai-ultra"].notes).toHaveLength(3);
  });
});

describe("voice", () => {
  // parity: P10-063, P10-073, P10-072, P10-080
  it("lists the providers of each side and the fields each one needs", () => {
    expect(STT_PROVIDERS).not.toContain("edge");
    expect(TTS_PROVIDERS).not.toContain("groq");
    expect(STT_PROVIDERS.filter(offersVocabulary)).toEqual(["groq", "openai", "azure"]);
    const names = (fields: (typeof STT_FIELDS)["azure"]) => fields.map((field) => ("secret" in field ? field.secret : field.setting));
    expect(names(STT_FIELDS.azure)).toEqual(["azureOpenAIEndpoint", "AZURE_OPENAI_API_KEY", "azureSTTPreferredLanguage"]);
    expect(names(TTS_FIELDS.elevenLabs)).toEqual(["ELEVENLABS_TTS_API_KEY", "elevenLabsTTSVoiceID", "elevenLabsTTSModel", "elevenLabsTTSOutputFormat", "elevenLabsTTSBaseURL"]);
  });

  // parity: P10-075, P10-076, P10-081
  it("shows playback fields only while replies are read, and the mute switch only for paid providers", () => {
    const parts = (ttsProvider: AppSettings["ttsProvider"], ttsEnabled = true) => Object.values(ttsParts({ ttsEnabled, ttsProvider }));
    expect([parts("openai"), parts("edge"), parts("local"), parts("openai", false)]).toEqual([[true, true, false], [true, false, false], [false, false, true], [false, false, false]]);
  });

  // parity: P10-067, P10-068, P10-069
  it("ties a check to the key it was made with and keeps the guide until a key works", () => {
    const check = { provider: "groq", revision: 1, result: { kind: "invalidKey" } } as const;
    expect([currentCheck(check, "groq", 1), currentCheck(check, "groq", 2), currentCheck(check, "openai", 1)]).toEqual([check, undefined, undefined]);
    expect([showsKeyGuide(false, undefined), showsKeyGuide(true, check), showsKeyGuide(true, undefined)]).toEqual([true, true, false]);
    expect(connectionText("groq", { kind: "connected", ms: 812 })).toMatchObject({ text: "Connected. The response took 0.8 s.", tone: "success" });
    expect(connectionText("groq", { kind: "rateLimited" }).text).not.toBe(connectionText("openai", { kind: "rateLimited" }).text);
    expect(connectionText("groq", { kind: "failed", status: 500 }).text).toContain("500");
  });

  // parity: P10-070, P20-011
  it("runs the accurate Groq model until another is chosen", () => {
    expect([groqModel(" "), groqModel("whisper-large-v3-turbo")]).toEqual(["whisper-large-v3", "whisper-large-v3-turbo"]);
    expect([GROQ_LANGUAGES[0], groqLanguageTitle("")]).toEqual(["", t("settings.voice.stt.language.auto")]);
  });

  // parity: P20-003
  it("calls the system's own speech by its use, and never by the Mac's names on Windows", () => {
    expect([providerName("local", "transcription"), providerName("local", "speech"), providerName("openai", "speech")]).toEqual(["Apple Speech", "macOS Speech", "OpenAI"]);
    overrideStrings(windowsStrings);
    const names = [providerName("local", "transcription"), providerName("local", "speech")];
    (globalThis as any).__STRINGS__ = hubStrings();
    expect(new Set(names).size).toBe(2);
    expect(names.join()).not.toMatch(/Apple|Mac/i);
  });

  // parity: P10-079
  it("keeps an Edge voice that is gone, under the language its name tells", () => {
    const voice = (id: string, locale: string, gender = "Female"): EdgeVoice => ({ id, locale, gender, name: id.split("-").at(-1)! });
    const voices = [voice("ko-KR-SunHi", "ko-KR"), voice("ko-KR-InJoon", "ko-KR", "Male"), voice("en-US-Aria", "en-US")];
    expect(titles(voiceOptions(voices, "ko-KR-SunHi"))).toEqual(["SunHi (Female)", "InJoon (Male)"]);
    expect(voiceLocale(voices, "uz-Latn-UZ-MadinaNeural")).toBe("uz-Latn-UZ");
    expect(titles(localeOptions(voices, "ja-JP-NanamiNeural"))).toEqual(["en-US", "ja-JP (unavailable)", "ko-KR"]);
    expect(titles(voiceOptions(voices, "ja-JP-NanamiNeural"))).toEqual(["Saved voice unavailable: ja-JP-NanamiNeural"]);
    expect(firstVoice(voices, "en-US")).toBe("en-US-Aria");
  });

  // parity: P10-082
  it("lists meeting values set elsewhere and cuts a long instruction", () => {
    expect(titles(transcriberOptions("groq:new"))).toContain("Groq new");
    expect(leadOptions(20).map(({ value }) => value)).toEqual([5, 10, 15, 20, 30, 60]);
    expect([...normalizedInstructions(`  ${"\u{1F642}".repeat(2_001)}`)]).toHaveLength(2_000);
  });
});

describe("shortcuts", () => {
  const [CONTROL, OPTION, SHIFT, COMMAND] = [262_144, 524_288, 131_072, 1_048_576];
  const combo = (modifiers: number, keyCode?: number): Shortcut => ({ kind: "modifierCombo", modifiers, ...(keyCode === undefined ? {} : { keyCode }) }) as Shortcut;
  const twice = (modifiers: number): Shortcut => ({ kind: "doubleTapModifier", modifiers });
  const chord: Shortcut = { kind: "physicalModifierChord", physicalKeys: ["leftCommand", "rightCommand"] };

  // parity: P10-083
  it("draws the keys in the system's order", () => {
    const labels = (shortcut: Shortcut) => keyCaps(shortcut).map(({ label }) => label);
    expect([labels(combo(OPTION + CONTROL)), labels(twice(CONTROL)), labels(combo(SHIFT, 6)), labels(chord)]).toEqual([["control", "option"], ["control", "control"], ["shift", "Z"], ["left", "right"]]);
    expect([combo(0), twice(CONTROL + OPTION), combo(0, 49), chord].map(isUsable)).toEqual([false, false, true, true]);
  });

  // parity: P10-084
  it("refuses a shortcut that another role would also start, both ways round", () => {
    for (const [one, other, expected] of [[combo(CONTROL), twice(CONTROL), true], [combo(CONTROL + OPTION), twice(SHIFT), false], [chord, combo(COMMAND), true], [chord, twice(COMMAND), true], [chord, combo(COMMAND, 49), false]] as const) {
      expect([conflicts(one, other), conflicts(other, one)]).toEqual([expected, expected]);
    }
    const current = { pushToTalk: combo(CONTROL + OPTION), quickInput: twice(CONTROL), focusPickle: chord };
    expect(shortcutRefusal(twice(COMMAND), "quickInput", current)).toBe("shortcutConflict");
    expect(shortcutRefusal(combo(CONTROL), "quickInput", current)).toBeUndefined();
    expect(shortcutRefusal(combo(0), "quickInput", current)).toBe("shortcutInvalid");
  });
});

describe("rows that depend on the system", () => {
  const host = (part: Partial<BackgroundHostState> = {}): BackgroundHostState => ({ isAvailable: true, isOn: true, registration: "enabled", hostRunsInBackground: true, isBusy: false, stopFailed: false, ...part });

  // parity: P10-018, P10-019, P10-020, P10-021, P10-022
  it("background running: hidden in a development build, else why it is not in effect", () => {
    expect(backgroundHostRow(host({ isAvailable: false }))).toBeUndefined();
    expect(backgroundHostRow(host())).toEqual({ showsOpenLoginItems: false, showsRestart: true, confirmsTurnOff: true, hasFollowUp: true });
    expect(backgroundHostRow(host({ registration: "requiresApproval" }))).toMatchObject({ statusKey: expect.stringMatching(/requiresApproval$/), showsOpenLoginItems: true });
    expect(backgroundHostRow(host({ registration: "notFound" }))?.statusKey).toMatch(/notFound$/);
    expect(backgroundHostRow(host({ hostRunsInBackground: false }))).toMatchObject({ statusKey: expect.stringMatching(/pendingRestart$/), confirmsTurnOff: false });
    expect(backgroundHostRow(host({ isOn: false, hostRunsInBackground: false }))?.hasFollowUp).toBe(false);
    expect(backgroundHostRow(host({ isOn: false, hostRunsInBackground: false, error: "x" }))?.hasFollowUp).toBe(true);
  });

  // parity: P10-102
  it("permissions: a button only while something is missing", () => {
    expect(permissionView({ target: "microphone", isGranted: true }).button).toBeUndefined();
    expect(permissionView({ target: "microphone", isGranted: false }).button?.titleKey).not.toBe(permissionView({ target: "browserContent", isGranted: false }).button?.titleKey);
  });

  // parity: P10-106, P10-107, P10-109, P23-097
  it("tools: a name this build does not know survives, and app control follows its tool", () => {
    const off = withTool(["future_tool"], "picky_device_control", false);
    expect(off).toEqual(["future_tool", "picky_device_control"]);
    expect(BUILTIN_TOOLS.map(({ titleKey }) => t(titleKey))).toEqual(["Screen pointing & drawing", "Read user guide", "Operate apps"]);
    expect(BUILTIN_TOOLS.every(({ detailKey }) => t(detailKey) !== detailKey)).toBe(true);
    expect([enabledToolCount(off), showsDeviceControl(off), showsDeviceControl(withTool(off, "picky_device_control", true))]).toEqual([2, false, true]);
    expect(chromeAnswerOptions().map(({ value }) => value)).toEqual(["off", "after3s", "after5s", "after10s", "instant", "denyAfter3s", "denyAfter5s", "denyAfter10s"]);
  });

  // parity: P11-299
  it("text sizes run from 90 to 130 and from 70 to 250 percent", () => {
    for (const [options, first, last] of [[appScaleOptions, "90%", "130%"], [contentScaleOptions, "70%", "250%"]] as const) expect([options[0]!.title, options.at(-1)!.title]).toEqual([first, last]);
  });

  // parity: P10-090, P19-213
  it("the reply preview has the sizes of the real bubble", () => {
    expect(BUBBLE_SIZES.map((size) => bubbleMetrics(size).fontSize)).toEqual([12, 13, 15, 17]);
    expect(bubbleMetrics("standard")).toMatchObject({ verticalPadding: 8, horizontalPadding: 12, maxTextWidth: 357, headerFontSize: 11 });
    expect(bubbleParagraphs("a\nb\n\nc")).toEqual(["a\nb", "c"]);
  });

  // parity: P11-301
  it("cuts a path before its last folder on every system", () => {
    expect([cutMiddle("/Users/me/work"), cutMiddle("C:\\Users\\me"), cutMiddle("work")]).toEqual([["/Users/me", "/work"], ["C:\\Users", "\\me"], ["work", ""]]);
  });
});
