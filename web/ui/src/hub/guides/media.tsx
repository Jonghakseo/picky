/**
 * A guide's pictures. A browser cannot hold an animated GIF still or pause it, so both are drawn on a canvas: a card shows the first
 * frame, and the viewer plays the frames itself.
 */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubCircleButton } from "../components/buttons";
import { HubPlaceholder } from "../components/states";

async function bytesOf(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.blob();
}

function draw(canvas: HTMLCanvasElement, picture: CanvasImageSource, width: number, height: number): void {
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  canvas.getContext("2d")!.drawImage(picture, 0, 0);
}

/** How far outside the view a cover is already read. */
const READ_AHEAD = "400px";

/** The first frame, filling its place. It is read when it comes near the view, and no larger than it is drawn. */
export function GuideCover({ url }: { url: string | undefined }): JSX.Element {
  const box = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hasFailed, setFailed] = useState(url === undefined);
  useEffect(() => {
    setFailed(url === undefined);
    if (url === undefined) return;
    const stop = new AbortController();
    const load = async (): Promise<void> => {
      const file = await bytesOf(url, stop.signal);
      const picture = await createImageBitmap(file, { resizeWidth: Math.ceil(box.current!.clientWidth * devicePixelRatio), resizeQuality: "high" });
      if (!stop.signal.aborted && canvas.current) draw(canvas.current, picture, picture.width, picture.height);
      picture.close();
    };
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
      observer.disconnect();
      load().catch(() => { if (!stop.signal.aborted) setFailed(true); });
    }, { rootMargin: READ_AHEAD });
    observer.observe(box.current!);
    return () => {
      observer.disconnect();
      stop.abort();
    };
  }, [url]);
  return <span ref={box} class="hg-cover" aria-hidden="true">{hasFailed ? <HubPlaceholder icon="photo" /> : <canvas ref={canvas} />}</span>;
}

/** The type a file server gave, or the one of the file's name: a decoder takes nothing unnamed. */
const typeOf = (file: Blob, url: string): string => (file.type.startsWith("image/") ? file.type : url.endsWith(".png") ? "image/png" : "image/gif");

/** Runs through the frames for as long as `isPlaying` answers true. A decoder keeps no more than the frame on screen. */
class FramePlayer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private frame = 0;
  private isClosed = false;
  private constructor(private readonly decoder: ImageDecoder, private readonly canvas: HTMLCanvasElement) {}

  static async open(file: Blob, type: string, canvas: HTMLCanvasElement): Promise<FramePlayer> {
    const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type });
    await Promise.all([decoder.tracks.ready, decoder.completed]);
    const player = new FramePlayer(decoder, canvas);
    await player.show();
    return player;
  }

  get isAnimated(): boolean { return (this.decoder.tracks.selectedTrack?.frameCount ?? 1) > 1; }

  play(): void {
    if (this.timer !== undefined || this.isClosed || !this.isAnimated) return;
    this.timer = setTimeout(() => undefined, 0);
    void this.run();
  }
  pause(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  close(): void {
    this.pause();
    this.isClosed = true;
    this.decoder.close();
  }

  /** Draws the frame and answers how long it stays, in milliseconds. */
  private async show(): Promise<number> {
    const { image } = await this.decoder.decode({ frameIndex: this.frame });
    if (!this.isClosed) draw(this.canvas, image, image.displayWidth, image.displayHeight);
    const stays = (image.duration ?? 100_000) / 1_000;
    image.close();
    return stays;
  }
  private async run(): Promise<void> {
    try {
      const stays = await this.show();
      if (this.timer === undefined || this.isClosed) return;
      this.timer = setTimeout(() => {
        this.frame = (this.frame + 1) % this.decoder.tracks.selectedTrack!.frameCount;
        void this.run();
      }, stays);
    } catch { /* Closed while it decoded. */ }
  }
}

export function GuidePicture({ url, isPlaying, onToggle }: { url: string; isPlaying: boolean; onToggle: () => void }): JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<FramePlayer | undefined>(undefined);
  const wanted = useRef(isPlaying);
  wanted.current = isPlaying;
  const [state, setState] = useState<"loading" | "still" | "animated" | "failed">("loading");
  useEffect(() => {
    const stop = new AbortController();
    setState("loading");
    bytesOf(url, stop.signal).then((file) => FramePlayer.open(file, typeOf(file, url), canvas.current!)).then((opened) => {
      if (stop.signal.aborted) return opened.close();
      player.current = opened;
      setState(opened.isAnimated ? "animated" : "still");
      if (wanted.current) opened.play();
    }).catch(() => { if (!stop.signal.aborted) setState("failed"); });
    return () => {
      stop.abort();
      player.current?.close();
      player.current = undefined;
    };
  }, [url]);
  useEffect(() => { if (isPlaying) player.current?.play(); else player.current?.pause(); }, [isPlaying]);
  return (
    <div class="hg-picture" data-state={state}>
      <canvas ref={canvas} aria-hidden="true" />
      {state === "failed" && <HubPlaceholder icon="photo" />}
      {state === "animated" && <HubCircleButton icon={isPlaying ? "pause.fill" : "play.fill"} size={32} label={t(isPlaying ? "hub.guides.viewer.pause" : "hub.guides.viewer.play")} onPress={onToggle} />}
    </div>
  );
}
