/**
 * The cards in the corners of the display that shows the dock (Picky/HUD/Toast/PickyHUDNoticePanelsController.swift): at the top right
 * the Picky service, an alarm while no dock is there to ring in, and credentials about to be used; at the bottom right one toast.
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { AlarmCardView, HudToastView, ServiceCard, VaultCards } from "@ui/hud-panels/components/Notices";
import { cornerStack, visibleServiceNotice, type AlarmCard, type HudToast, type ServiceAction, type ServiceNotice, type VaultResolution } from "@ui/hud-panels/model/notices";
import type { VaultState } from "../../../client-core/src/page/protocol";
import type { Size } from "../dock/layout";
import type { PageSource } from "../page/source";
import { vaultNotice } from "./notices";

type Corner = "service" | "alarm" | "vault";

export interface CornerNoticesProps {
  source: PageSource;
  area: Size;
  service: ServiceNotice | undefined;
  onService(action: ServiceAction): void;
  onServiceDetails(): void;
  /** Only while the dock does not show it. */
  alarm: AlarmCard | undefined;
  onSnooze(id: string): void;
  onDismissAlarm(id: string): void;
  vault: VaultState | undefined;
  toast: HudToast | undefined;
  onToastAction(toast: HudToast): void;
  onToastDismiss(toast: HudToast): void;
}

export function CornerNotices({ source, area, service, onService, onServiceDetails, alarm, onSnooze, onDismissAlarm, vault, toast, onToastAction, onToastDismiss }: CornerNoticesProps): JSX.Element {
  const [closed, setClosed] = useState<ServiceNotice | undefined>(undefined);
  const [heights, setHeights] = useState<Partial<Record<Corner, number>>>({});
  const [answers, setAnswers] = useState<Readonly<Record<string, VaultResolution>>>({});
  // Its cause cleared: the same trouble later is a new notice.
  const isWell = service === undefined;
  useEffect(() => { if (isWell) setClosed(undefined); }, [isWell]);
  const shown = visibleServiceNotice(service, closed);

  const waiting = vault?.notices ?? [];
  const ids = waiting.map(({ id }) => id).join("\n");
  const said = useRef(new Set<string>());
  useEffect(() => {
    // A use that nobody shows is refused, so the page says at once that these are on screen.
    for (const { id } of waiting) if (!said.current.has(id)) void source.command("vault.acknowledgeNotice", { noticeId: id });
    said.current = new Set(waiting.map(({ id }) => id));
    setAnswers((held) => Object.fromEntries(Object.entries(held).filter(([id]) => said.current.has(id))));
  }, [ids]);
  const answer = async (noticeId: string, action: "cancel" | "useNow"): Promise<void> => {
    setAnswers((held) => ({ ...held, [noticeId]: "resolving" }));
    const outcome = await source.command("vault.resolveNotice", { noticeId, action });
    // Taken: the card goes when the Host's list says so.
    if (!outcome.ok) setAnswers((held) => (said.current.has(noticeId) ? { ...held, [noticeId]: action === "cancel" ? "cancelFailed" : "useNowFailed" } : held));
  };

  const present: Record<Corner, boolean> = { service: shown !== undefined, alarm: alarm !== undefined, vault: waiting.length > 0 };
  const measured = Object.fromEntries((Object.keys(present) as Corner[]).flatMap((name) => (present[name] && heights[name] !== undefined ? [[name, heights[name]!]] : [])));
  const frames = cornerStack({ x: 0, y: 0, ...area }, measured);
  const place = (name: Corner, children: ComponentChildren): JSX.Element => (
    <Placed key={name} name={name} frame={frames[name]} onHeight={(height) => setHeights((held) => (held[name] === height ? held : { ...held, [name]: height }))}>{children}</Placed>
  );
  return (
    <>
      {shown ? place("service", <ServiceCard notice={shown} onAction={onService} onDetails={onServiceDetails} onDismiss={() => setClosed(shown)} />) : null}
      {alarm ? place("alarm", <AlarmCardView alarm={alarm} onSnooze={onSnooze} onDismiss={onDismissAlarm} />) : null}
      {waiting.length > 0 ? place("vault", <VaultCards notices={waiting.map(vaultNotice)} resolutions={answers} onCancel={(id) => void answer(id, "cancel")} onUseNow={(id) => void answer(id, "useNow")} />) : null}
      {toast ? <div class="hud-toast" data-toast={toast.kind} data-chrome={14}><HudToastView toast={toast} onAction={() => onToastAction(toast)} onDismiss={() => onToastDismiss(toast)} /></div> : null}
    </>
  );
}

function Placed({ name, frame, onHeight, children }: { name: Corner; frame: { x: number; y: number; width: number } | undefined; onHeight: (height: number) => void; children: ComponentChildren }): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const report = (): void => { if (node.current) onHeight(node.current.offsetHeight); };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(node.current!);
    return () => observer.disconnect();
  }, []);
  return <div ref={node} class="hud-corner" data-corner={name} data-chrome={14} style={frame ? { left: `${frame.x}px`, top: `${frame.y}px`, width: `${frame.width}px` } : { visibility: "hidden" }}>{children}</div>;
}
