import "@ui/hub/conversation/reading.css";
import "@ui/hub/conversation/conversation.css";
import type { JSX } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { ConversationPage, type ConversationActions, type ConversationData } from "@ui/hub/conversation/ConversationPage";
import type { HandedPickle } from "@ui/hub/conversation/model";
import type { HubPageProps } from "@ui/hub/shell/registry";
import type { CommandOutcome, Cut, HandedPickleState, MainMessage, MainState } from "../../../../client-core/src/page/protocol";
import type { HubHost, HubPageModule } from "../host";
import { copyText, failureText, sayFailure, taskFailureText } from "../shared/home";
import { mainDraft } from "../shared/main-draft";
import { useTopic } from "../topics";

/** A place for a picture whose address is not known yet. */
const NO_PICTURE = "data:,";
/** Swift counts a `Date` from 2001. */
const SWIFT_EPOCH_MS = Date.UTC(2001, 0, 1);

/** Whole messages: older ones than the topic carries are read once, and one that came cut is read in full. */
function useMessages({ source }: HubHost, main: MainState | undefined): readonly MainMessage[] {
  const [earlier, setEarlier] = useState<ReadonlyArray<Cut<MainMessage>>>([]);
  const [full, setFull] = useState<Readonly<Record<string, MainMessage>>>({});
  const items = main?.messages.items ?? [];
  const [firstId, older] = [items[0]?.id, main?.messages.older ?? 0];
  useEffect(() => {
    if (firstId === undefined || older === 0) return setEarlier([]);
    let isCurrent = true;
    void (async () => {
      const read: Array<Cut<MainMessage>> = [];
      for (let more = older; more > 0;) {
        const page = await source.command("main.messages", { before: read[0]?.id ?? firstId });
        if (!isCurrent || !page.ok || page.value.items.length === 0) return;
        read.unshift(...page.value.items);
        more = page.value.older;
      }
      setEarlier(read);
    })();
    return () => { isCurrent = false; };
  }, [firstId, older]);
  const shown = useMemo(() => (older === 0 ? items : [...earlier, ...items]), [earlier, older, main?.messages]);
  useEffect(() => {
    for (const { id, cut } of shown) {
      if (cut !== true || full[id]) continue;
      void source.command("main.message", { messageId: id }).then((outcome) => { if (outcome.ok) setFull((held) => ({ ...held, [id]: outcome.value })); });
    }
  }, [shown]);
  return useMemo(() => shown.map((message) => (message.cut === true ? full[message.id] ?? message : message)), [shown, full]);
}

/** Where the page loads pictures from. An address is asked for when a message first wants it. */
function useFileUrls({ source }: HubHost): (path: string) => string {
  const [urls, setUrls] = useState<Readonly<Record<string, string>>>({});
  const asked = useMemo(() => new Set<string>(), []);
  return useMemo(() => (path) => {
    if (!asked.has(path)) {
      asked.add(path);
      void source.command("file.describe", { sessionId: "main", path }).then((outcome) => { if (outcome.ok) setUrls((held) => ({ ...held, [path]: `/files/${outcome.value.fileId}` })); });
    }
    return urls[path] ?? NO_PICTURE;
  }, [urls]);
}

/** Why it did not go through, or nothing. */
const reasonOf = async (work: Promise<CommandOutcome>, words = failureText): Promise<string | undefined> => {
  const outcome = await work;
  return outcome.ok ? undefined : words(outcome.error);
};

export function handedPickles(pickles: Readonly<Record<string, HandedPickleState>>): Record<string, HandedPickle> {
  return Object.fromEntries(Object.entries(pickles).map(([id, { archived: _, ...pickle }]) => [id, pickle]));
}

function Conversation({ host, ...props }: HubPageProps & { host: HubHost }): JSX.Element {
  const { source } = host;
  const main = useTopic(host, "main");
  const pickles = useTopic(host, "handedPickles")?.pickles;
  const [resumeCommand, setResumeCommand] = useState<string>();
  const [isResetting, setResetting] = useState(false);
  const messages = useMessages(host, main);
  const fileUrl = useFileUrls(host);
  const piSession = main?.piSession;
  useEffect(() => {
    let isCurrent = true;
    setResumeCommand(undefined);
    if (piSession?.sessionFilePath) void source.command("main.resumeCommand", {}).then((outcome) => { if (isCurrent && outcome.ok) setResumeCommand(outcome.value.command); });
    return () => { isCurrent = false; };
  }, [piSession?.sessionFilePath, piSession?.cwd]);

  const actions = useMemo((): ConversationActions => ({
    async send(text, replyTo) {
      const reason = await reasonOf(source.command("main.send", { text, ...(replyTo ? { replyTo } : {}) }));
      return reason === undefined ? { ok: true } : { ok: false, reason };
    },
    newConversation() {
      setResetting(true);
      void sayFailure(host, source.command("main.new", {})).finally(() => setResetting(false));
    },
    copy: (text) => void copyText(host, text),
    controlTask: (taskId, action) => reasonOf(source.command("main.controlTask", { taskId, action }), taskFailureText),
    resolveDelegation: (decisionId, choice) => reasonOf(source.command("main.resolveDelegation", { decisionId, choice }), taskFailureText),
    openLink: host.openLink,
    openFile: (path) => void sayFailure(host, source.command("shell.openFile", { sessionId: "main", path })),
    fileUrl,
    openPickle: (id) => void host.openPickle(id),
    // The guides begin with the one about speaking.
    openVoicePractice: () => host.navigator.send({ type: "show", page: "guides" }),
    async setNotify(sessionId, enabled) {
      const detail = await reasonOf(source.command("session.setNotify", { sessionId, channel: "system", enabled }));
      return detail === undefined ? { ok: true } : { ok: false, reason: "failed", detail };
    },
    // Whether the system shows Picky's notifications is the shell's to say: until it does, none is taken for blocked.
    recheckNotifications: () => {},
    openNotificationSettings: () => {},
  }), [fileUrl]);

  const { firstReplyDate } = (host.settings.value?.values.onboardingProgress ?? {}) as { firstReplyDate?: number };
  const handed = useMemo(() => handedPickles(pickles ?? {}), [pickles]);
  const data: ConversationData = {
    isLoaded: main?.loaded === true, messages, tasks: main?.tasks ?? NONE, decisions: main?.decisions ?? NONE, pickles: handed, notificationsBlocked: false, isResetting,
    ...(resumeCommand === undefined ? {} : { resumeCommand }), ...(firstReplyDate === undefined ? {} : { firstReplyAt: SWIFT_EPOCH_MS + firstReplyDate * 1_000 }),
  };
  return <ConversationPage {...props} data={data} actions={actions} draft={host.shared(mainDraft)} />;
}
const NONE: never[] = [];

export const page: HubPageModule = (host) => ({ component: (props) => <Conversation {...props} host={host} />, ownsScrolling: true });
