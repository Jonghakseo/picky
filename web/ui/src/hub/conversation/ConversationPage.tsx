/** The conversation with the main agent (`PickyHubConversationPage`): a fixed head, the transcript, and the field. */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import { t } from "../../i18n";
import { useHub } from "../components/environment";
import { HubEllipsisMenu } from "../components/menus";
import type { HubPageProps } from "../shell/registry";
import { Composer } from "./Composer";
import type { ConversationDraft, SendResult } from "./draft";
import { Transcript, type TranscriptActions, type TranscriptData } from "./Transcript";

export interface ConversationData extends TranscriptData {
  /** Continues the conversation in a terminal, quoted for the system's shell. Absent while Pi has no session of it. */
  resumeCommand?: string;
  isResetting: boolean;
}
export interface ConversationActions extends TranscriptActions {
  /** `reason` says why it was not sent, in the user's language. */
  send(text: string, replyTo: PickyReplyReference | undefined): Promise<SendResult>;
  newConversation(): void;
  copy(text: string): void;
}
export interface ConversationPageProps extends HubPageProps {
  data: ConversationData;
  actions: ConversationActions;
  /** Kept by the hosting page, so it outlives this one. */
  draft: ConversationDraft;
  /** The clock; tests stop it. */
  readNow?: () => number;
}

const COPIED_MS = 1_500;

function Header({ navigator, data, actions }: Pick<ConversationPageProps, "navigator" | "data" | "actions">): JSX.Element {
  const { mainAgentName } = useHub();
  const [isCopied, setCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [isCopied]);
  const { resumeCommand } = data;
  return (
    <header class="hv-head">
      <div>
        <div><h1>{t("hub.nav.conversation")}</h1><p class="hb-selectable" title={mainAgentName}>{t("hub.page.conversation.subtitle", mainAgentName)}</p></div>
        {isCopied && <span role="status">{t("hub.conversation.copied")}</span>}
        <HubEllipsisMenu
          label={t("hub.conversation.moreActions")}
          actions={[
            ...(resumeCommand === undefined ? [] : [{ title: t("hub.conversation.copyResume"), onSelect: () => { actions.copy(resumeCommand); setCopied(true); } }]),
            { title: t("hub.conversation.newSession"), disabled: data.isResetting, onSelect: actions.newConversation }, "divider",
            { title: t("mainAgent.name.change"), onSelect: () => navigator.send({ type: "showSettings", leaf: "mainAgentName" }) },
          ]}
        />
      </div>
    </header>
  );
}

export function ConversationPage({ isActive, navigator, data, actions, draft, readNow = Date.now }: ConversationPageProps): JSX.Element {
  return (
    <div class="hv-page">
      <Header navigator={navigator} data={data} actions={actions} />
      <Transcript data={data} now={readNow()} isActive={isActive} navigator={navigator} actions={actions} onReply={draft.reply} />
      <Composer draft={draft} onSend={actions.send} />
    </div>
  );
}
