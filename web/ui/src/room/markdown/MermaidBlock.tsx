/**
 * A ```mermaid fence drawn as a diagram, matching the Mac bubble
 * (`Picky/HUD/Mermaid/PickyMermaidDiagramView.swift`): the code block frame, a
 * caption with the diagram kind and a source toggle, and the diagram in a
 * sideways scroller that fades at the trailing edge while more is off-screen.
 *
 * The layout engine and the painter (`mermaid-diagram.tsx`) load together the
 * first time a reply contains a mermaid fence. Until then, and whenever a
 * source cannot be drawn, the block is the ordinary code block.
 */
import { useEffect, useState } from "preact/hooks";
import type { JSX } from "preact";

import type { MermaidLayout } from "./mermaid-layout";
import { CodeBlock } from "./CodeBlock";

type Engine = typeof import("./mermaid-diagram");

let engine: Promise<Engine> | null = null;
let loadedEngine: Engine | null = null;
const layoutCache = new Map<string, MermaidLayout | null>();

function loadEngine(): Promise<Engine> {
  engine ??= import("./mermaid-diagram").then((module) => {
    loadedEngine = module;
    return module;
  });
  return engine;
}

/** A source is laid out once, and the last 64 are kept: a bubble or a report that is drawn again costs nothing. */
export function cachedLayout(loaded: Pick<Engine, "layoutMermaid">, source: string): MermaidLayout | null {
  if (!layoutCache.has(source)) {
    if (layoutCache.size >= 64) layoutCache.delete(layoutCache.keys().next().value as string);
    layoutCache.set(source, loaded.layoutMermaid(source));
  }
  return layoutCache.get(source) ?? null;
}

export function MermaidBlock({ source, fallback }: { source: string; /** What shows where the diagram cannot; the room's code block without one. */ fallback?: JSX.Element | undefined }): JSX.Element {
  const [loaded, setLoaded] = useState<Engine | null>(() => loadedEngine);
  const [showsSource, setShowsSource] = useState(false);

  useEffect(() => {
    if (loaded) return;
    let live = true;
    loadEngine().then(
      (module) => {
        if (live) setLoaded(module);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [loaded]);

  const layout = loaded ? cachedLayout(loaded, source) : null;
  if (!loaded || !layout) return fallback ?? <MermaidFallback source={source} />;
  const { MermaidFrame } = loaded;
  return (
    <MermaidFrame
      source={source}
      layout={layout}
      showsSource={showsSource}
      onToggleSource={() => setShowsSource((value) => !value)}
    />
  );
}

/**
 * While the engine loads, and for a diagram it cannot draw (an unsupported kind, a parse failure,
 * a source too long), the source shows as an ordinary code block: framed, with its copy button.
 */
export function MermaidFallback({ source }: { source: string }): JSX.Element {
  return <CodeBlock text={source} lang="mermaid" />;
}
