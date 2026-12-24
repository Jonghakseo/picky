// The page `contact-sheet.mjs` builds: every mapped icon at 12, 16 and 20 px on light and dark, beside its SF Symbol name.
import { render, type JSX } from "preact";

import map from "../../icon/map.json";
import { Glyph, type GlyphDrawing } from "../../src/icon/Glyph";
import { Mark, type MarkName } from "../../src/icon/Mark";
import { MARKS } from "../../src/icon/marks.generated";
import { SYMBOLS } from "../../src/icon/symbols.generated";

interface Entry {
  fluent?: string;
  custom?: string;
  style: "regular" | "filled";
  heavy?: boolean;
  note?: string;
}

const SIZES = [12, 16, 20];

function Row({ children }: { children: (size: number) => JSX.Element | null }): JSX.Element {
  return (
    <div class="sizes">
      {["light", "dark"].map((theme) => (
        <span key={theme} class={theme}>{SIZES.map((size) => <span key={size}>{children(size)}</span>)}</span>
      ))}
    </div>
  );
}

function SymbolCard({ name, entry }: { name: string; entry: Entry }): JSX.Element {
  const glyph: GlyphDrawing = SYMBOLS[name as keyof typeof SYMBOLS];
  return (
    <div class="card">
      <b>{name}</b>
      <Row>{(size) => <Glyph glyph={glyph} size={size} />}</Row>
      {entry.heavy && <Row>{(size) => <Glyph glyph={glyph} variant="filled" size={size} />}</Row>}
      <small>{entry.custom ? "drawn for Picky" : `${entry.fluent} ${entry.style}`}{entry.heavy ? ", heavy below" : ""}</small>
      {entry.note && <p>{entry.note}</p>}
    </div>
  );
}

function Section({ title, entries }: { title: string; entries: [string, Entry][] }): JSX.Element {
  return (
    <section>
      <h2>{title} ({entries.length})</h2>
      <div class="grid">{entries.map(([name, entry]) => <SymbolCard key={name} name={name} entry={entry} />)}</div>
    </section>
  );
}

const entries = Object.entries(map.symbols as Record<string, Entry>);
render(
  <main>
    <h1>Icons of the Windows client, by SF Symbol name</h1>
    <Section title="Drawn for Picky" entries={entries.filter(([, entry]) => entry.custom)} />
    <Section title="Fluent, not an obvious match" entries={entries.filter(([, entry]) => !entry.custom && entry.note)} />
    <Section title="Fluent, direct match" entries={entries.filter(([, entry]) => !entry.custom && !entry.note)} />
    <section>
      <h2>Asset catalog ({Object.keys(MARKS).length})</h2>
      <div class="grid">
        {Object.keys(MARKS).map((name) => (
          <div key={name} class="card"><b>{name}</b><Row>{(size) => <Mark name={name as MarkName} size={size} />}</Row></div>
        ))}
      </div>
    </section>
  </main>,
  document.body,
);
