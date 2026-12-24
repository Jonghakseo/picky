/** The Dashboard and the Guides on fixture data. The dashboard opens as the Mac's render gallery does. */
import { signal } from "@preact/signals";
import guidesJson from "../../../../Picky/Resources/hub-guides.json";
import type { DashboardActions, DashboardData } from "../../src/hub/dashboard/DashboardPage";
import { readGuides } from "../../src/hub/guides/catalog";
import { NO_UPDATE } from "../../src/hub/dashboard/update";
import { recorded } from "./fixture";
import { fullCalendar } from "./home-calendar";
import { settingsActions } from "./settings-fixture";

const query = new URLSearchParams(location.search);
export const guides = signal(readGuides(JSON.stringify(guidesJson)));

/** Two frames of one pixel each, red and blue, a tenth of a second long. */
const frame = (color: 0 | 1): number[] => [0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, color ? 0x4c : 0x44, 1, 0];
const GIF = `data:image/gif;base64,${btoa(String.fromCharCode(...[..."GIF89a"].map((letter) => letter.charCodeAt(0)), 1, 0, 1, 0, 0x80, 0, 0, 255, 0, 0, 0, 0, 255, ...frame(0), ...frame(1), 0x3b))}`;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
/** The pictures are 100 MB, so the harness has none unless `media` names a folder that serves them. */
export const mediaUrl = (name: string): string => (query.has("media") ? `${query.get("media")}/${name}` : name.endsWith(".gif") ? GIF : PNG);

const at = new Date(2026, 6, 13).getTime();
export const dashboard = signal<DashboardData>({
  userName: "Nookpi", identity: { name: "Picky", canEdit: true, needsSetup: false, loadFailed: false, sync: "synchronized" },
  setup: { permissions: [{ id: "microphone", isGranted: false }, { id: "accessibility", isGranted: false }, { id: "screenRecording", isGranted: false }], hasNoUsableModel: false, isCommandStale: true },
  sessions: [], expiredServices: [], activity: { kind: "loaded", startedAt: [at, at + 1, at + 2] }, guides: guides.value, plugins: [],
});
export const changeDashboard = (part: Partial<DashboardData>): void => { dashboard.value = { ...dashboard.value, ...part }; };

/** Everything there can be to say, once Picky is set up. */
export const fullDashboard = {
  setup: { permissions: [{ id: "microphone", isGranted: true }], hasNoUsableModel: false, isCommandStale: false },
  sessions: [{ id: "s1", title: "Release notes", status: "waiting_for_input", hasQuestion: true, updatedAt: 1 }], jobs: fullCalendar.jobs, memory: { count: 3, summary: "Merge 2 \u00b7 Redact 1" }, expiredServices: [{ id: "google", title: "Google" }],
  activity: { kind: "loaded", startedAt: [at], medal: { kind: "next", tier: "gold", name: "Night owl", tierName: "Gold", rule: "Start 10 Pickles after midnight.", progress: { text: "7 / 10", fraction: 0.7 } } },
  remote: { isWebOn: true, isTelegramOn: true, gateway: "running", paired: 2, online: 1 },
  plugins: [{ id: "excalidraw", title: "Excalidraw", summary: "Draws diagrams.", isInstalled: true, isBusy: false }, { id: "todo", title: "To-do", summary: "Keeps a list of what is left.", isInstalled: false, isBusy: false, error: "npm failed" }],
  update: { currentVersion: "0.20.6", notice: { phase: { kind: "available" }, version: "0.21.0", releaseNotesUrl: "https://picky.day/notes", isInformationOnly: false } },
} satisfies Partial<DashboardData>;


const none = (): void => undefined;
export const dashboardActions = recorded<DashboardActions>({
  refresh: none, refreshStatistics: none, identity: settingsActions.identity, health: none, update: { run: none, openReleaseNotes: none, later: none, noticeEnded: () => changeDashboard({ update: { currentVersion: "0.20.6", notice: NO_UPDATE } }) },
  setup: { grant: none, findApp: none, connectAccount: none, reinstallCommand: none, setLoginItem: (isOn) => { const { setup } = dashboard.value; if (setup.loginItem) changeDashboard({ setup: { ...setup, loginItem: { ...setup.loginItem, isOn, isFirstRun: false } } }); }, openLoginItems: none, loginItemSeen: none },
  plugins: { install: none, remove: none }, openPickle: (id) => id === "s1", copy: none,
}, "dashboard.");
