import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

// Loaded at run time: Vite 5 (vitest) does not know the `node:sqlite` builtin and fails to resolve a static import of it.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: typeof DatabaseSyncType };

/**
 * `<appSupportDir>/Host/picky.db`: the Host's SQLite file for data that only the Host writes, that keeps growing, and that is
 * queried rather than read whole (docs/inbox-plan.md 4.2). The mailbox lives here; alarms are meant to follow. Memory, cron job
 * definitions, and settings stay out: other owners write them.
 *
 * `node:sqlite` is synchronous, and the Host relays every session message, so callers keep each statement small. WAL keeps a
 * reader from blocking the one writer. Every schema change is one more entry in `MIGRATIONS`, applied in order inside a
 * transaction and recorded in `schema_migrations`; an entry is never edited once shipped.
 */
export function pickyDatabasePath(appSupportDir: string): string {
  return path.join(appSupportDir, "Host", "picky.db");
}

interface Migration {
  readonly version: number;
  readonly sql: string;
  /** Runs after `sql`, in the same transaction, for a change SQL alone cannot say (moving rows into a new shape). */
  readonly then?: (db: DatabaseSyncType) => void;
}

/**
 * Migration 15: each meeting's memo rows become one Markdown text, oldest first (`created_at`, then insertion order), one line per memo:
 * `- mm:ss text` for one written during the recording (minutes can pass 59), `- text` for one written after. A line break inside a memo
 * becomes a space, so a memo stays one line. Written here rather than imported: a shipped migration must not change when a helper does.
 */
function memoRowsToDocument(db: DatabaseSyncType): void {
  const rows = db.prepare("SELECT meeting_id, text, at_ms FROM meeting_memos ORDER BY meeting_id, created_at, rowid").all() as Array<{ meeting_id: string; text: string; at_ms: number | bigint | null }>;
  const lines = new Map<string, string[]>();
  for (const row of rows) {
    const text = row.text.trim().replace(/[^\S\r\n]*[\r\n]\s*/gu, " ");
    let line = `- ${text}`;
    if (row.at_ms !== null) {
      const totalSeconds = Math.max(0, Math.floor(Number(row.at_ms) / 1000));
      line = `- ${String(Math.floor(totalSeconds / 60)).padStart(2, "0")}:${String(totalSeconds % 60).padStart(2, "0")} ${text}`;
    }
    const meetingLines = lines.get(row.meeting_id) ?? [];
    meetingLines.push(line);
    lines.set(row.meeting_id, meetingLines);
  }
  const update = db.prepare("UPDATE meetings SET memo = ? WHERE id = ?");
  for (const [meetingId, meetingLines] of lines) update.run(meetingLines.join("\n"), meetingId);
  db.exec("DROP TABLE meeting_memos");
}

function handMadeEventsToAttendees(db: DatabaseSyncType): void {
  const rows = db.prepare(`SELECT e.meeting_id, e.attendees FROM meeting_events e JOIN meetings m ON m.id = e.meeting_id
    WHERE e.origin <> 'google' AND m.status <> 'planned'`).all() as Array<{ meeting_id: string; attendees: string }>;
  const keep = db.prepare("UPDATE meetings SET attendees = ? WHERE id = ?");
  const drop = db.prepare("DELETE FROM meeting_events WHERE meeting_id = ?");
  for (const row of rows) {
    const attendees = JSON.parse(row.attendees) as unknown[];
    if (attendees.length > 0) keep.run(row.attendees, row.meeting_id);
    drop.run(row.meeting_id);
  }
}

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE inbox_items (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        attachments TEXT NOT NULL DEFAULT '[]',
        attachment_bytes INTEGER NOT NULL DEFAULT 0,
        source_kind TEXT NOT NULL,
        source_label TEXT,
        source_session_id TEXT,
        source_task_id TEXT,
        source_cron_job_id TEXT,
        source_key TEXT NOT NULL,
        dedupe_key TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deliver_at INTEGER,
        delivered_at INTEGER,
        opened_at INTEGER,
        done_at INTEGER,
        updates INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE UNIQUE INDEX inbox_items_dedupe ON inbox_items (source_key, dedupe_key) WHERE dedupe_key IS NOT NULL;
      CREATE INDEX inbox_items_due ON inbox_items (deliver_at) WHERE delivered_at IS NULL;
      CREATE TABLE inbox_posts (
        source_key TEXT NOT NULL,
        posted_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX inbox_posts_source ON inbox_posts (source_key, posted_at);
      CREATE TABLE inbox_meta (
        key TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      ) STRICT;
      INSERT INTO inbox_meta (key, value) VALUES ('revision', 0);
    `,
  },
  {
    // Alarms moved from the primary's `Core/alarms.json` (docs/inbox-plan.md step 0). `position` keeps the service's order.
    version: 2,
    sql: `
      CREATE TABLE alarms (
        id TEXT PRIMARY KEY,
        position INTEGER NOT NULL,
        data TEXT NOT NULL
      ) STRICT;
      CREATE TABLE host_meta (
        key TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      ) STRICT;
    `,
  },
  {
    // The GitHub connector's watch (docs/github-connector-plan.md 6): one row. `enabled` is the card's master switch, on by default;
    // `rate_limit` is the request-limit state as JSON, so a restart does not forget a wait GitHub asked for. The followed-PR tables
    // come with the watch itself.
    version: 3,
    sql: `
      CREATE TABLE github_watch (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        login TEXT,
        last_modified TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        rate_limit TEXT,
        last_success_at INTEGER,
        failures INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      INSERT INTO github_watch (id) VALUES (1);
    `,
  },
  {
    // The pull requests a Pickle follows (docs/github-connector-plan.md 6). `repo` compares without case, as GitHub does. `activity` and
    // `handoffs_24h` are JSON. `cursor_at` is the time up to which reviews and comments are accounted for; `handed_ci_head` is the head
    // commit whose CI failure was last raised. `github_unlinked_pr` is what auto linking skips. `github_own_comment` was made here for
    // comment ids a Pickle wrote; nothing uses it, and version 5 drops it (this entry stays as it shipped).
    version: 4,
    sql: `
      CREATE TABLE github_followed_pr (
        repo TEXT NOT NULL COLLATE NOCASE,
        number INTEGER NOT NULL,
        session_id TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('auto', 'manual')),
        branch TEXT,
        auto_manage INTEGER NOT NULL DEFAULT 0,
        response_mode TEXT NOT NULL DEFAULT 'ask' CHECK (response_mode IN ('ask', 'act')),
        state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed', 'merged')),
        follow_until INTEGER,
        last_seen_at INTEGER,
        last_wake_at INTEGER,
        handoffs_24h TEXT NOT NULL DEFAULT '[]',
        handed_ci_head TEXT,
        same_job_name TEXT,
        same_job_fail_count INTEGER NOT NULL DEFAULT 0,
        auto_manage_paused INTEGER NOT NULL DEFAULT 0,
        activity TEXT,
        cursor_at INTEGER NOT NULL,
        followed_at INTEGER NOT NULL,
        PRIMARY KEY (repo, number)
      ) STRICT;
      CREATE INDEX github_followed_pr_session ON github_followed_pr (session_id);
      CREATE TABLE github_unlinked_pr (
        session_id TEXT NOT NULL,
        repo TEXT NOT NULL COLLATE NOCASE,
        number INTEGER NOT NULL,
        unlinked_at INTEGER NOT NULL,
        title TEXT,
        PRIMARY KEY (session_id, repo, number)
      ) STRICT;
      CREATE TABLE github_own_comment (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX github_own_comment_created ON github_own_comment (created_at);
    `,
  },
  {
    // What the watching account or the PR's author wrote is never news, so no comment ids are kept (docs/github-connector-plan.md 5.3).
    version: 5,
    sql: `
      DROP TABLE IF EXISTS github_own_comment;
    `,
  },
  {
    // The last title and address read for a followed PR, so a PR this account cannot see still has a row after the Host restarts
    // (docs/github-connector-plan.md 11.7). The state was already kept.
    version: 6,
    sql: `
      ALTER TABLE github_followed_pr ADD COLUMN last_title TEXT;
      ALTER TABLE github_followed_pr ADD COLUMN last_url TEXT;
    `,
  },
  {
    // The response styles (docs/github-connector-plan.md, "대응 방식"). `github_response_style` holds the custom styles and the edited
    // built-ins ('ask' and 'act', whose NULL `name` or `instruction` is the default text of the language in `github_style_settings`).
    // A followed PR names its style in `response_style_id` (NULL: the default style) and carries its own `note`; the old
    // `response_mode` column is left in place and no longer read, and its values become the built-in ids.
    version: 7,
    sql: `
      CREATE TABLE github_response_style (
        id TEXT PRIMARY KEY,
        name TEXT,
        instruction TEXT,
        position INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE github_style_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        default_style_id TEXT NOT NULL DEFAULT 'ask',
        language TEXT CHECK (language IN ('ko', 'en'))
      ) STRICT;
      INSERT INTO github_style_settings (id) VALUES (1);
      ALTER TABLE github_followed_pr ADD COLUMN response_style_id TEXT;
      ALTER TABLE github_followed_pr ADD COLUMN note TEXT;
      UPDATE github_followed_pr SET response_style_id = response_mode;
    `,
  },
  {
    // Posts with the same key became a topic (docs/inbox-plan.md 4.1): an item that has arrived is never rewritten, so a later
    // post with its key is a new item, and the key no longer has to be unique. `first_delivered_at` remembers that an item arrived
    // even after "remind me again" sends it back to the schedule, so only an item that never arrived is replaced. Items sent back
    // before this migration cannot be told apart and stay replaceable.
    version: 8,
    sql: `
      DROP INDEX inbox_items_dedupe;
      CREATE INDEX inbox_items_topic ON inbox_items (source_key, dedupe_key) WHERE dedupe_key IS NOT NULL;
      ALTER TABLE inbox_items ADD COLUMN first_delivered_at INTEGER;
      UPDATE inbox_items SET first_delivered_at = delivered_at WHERE delivered_at IS NOT NULL;
    `,
  },
  {
    // Meeting mode (docs/meeting-mode-plan.md 5.2). Times are epoch milliseconds, except the linked event's own start and end, which
    // stay the ISO text the caller gave. `generation` is bumped when a meeting is retranscribed or starts recording (a deleted meeting's row
    // is gone, which drops its reports the same way), and a worker report for an older one is dropped. `awaiting_capture` is set from the moment a stop is accepted until the worker
    // reports the finished tracks. `next_action_number` keeps action numbers from ever being reused. `title_set` says the title came
    // from the user or an event, so a summary does not replace it. The search index is a trigram FTS5 table over the segment text
    // (queries under three characters use LIKE, which the index cannot serve).
    version: 9,
    sql: `
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        title_set INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL CHECK (source IN ('recorded', 'imported', 'planned')),
        status TEXT NOT NULL CHECK (status IN ('planned', 'recording', 'paused', 'transcribing', 'waitingApp', 'summarizing', 'ready', 'failed')),
        generation INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER,
        ended_at INTEGER,
        duration_ms INTEGER,
        content_hash TEXT,
        bytes INTEGER NOT NULL DEFAULT 0,
        interrupted INTEGER NOT NULL DEFAULT 0,
        awaiting_capture INTEGER NOT NULL DEFAULT 0,
        wait_reason TEXT CHECK (wait_reason IN ('needsApp', 'groqBudget')),
        wait_resume_at INTEGER,
        failure TEXT,
        visible_run_id TEXT,
        transcriber TEXT,
        notes_item_id TEXT,
        next_action_number INTEGER NOT NULL DEFAULT 1,
        auto_record INTEGER NOT NULL DEFAULT 0,
        briefing_item_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS meetings_content_hash ON meetings (content_hash) WHERE content_hash IS NOT NULL;
      CREATE INDEX IF NOT EXISTS meetings_status ON meetings (status);
      CREATE TABLE IF NOT EXISTS meeting_events (
        meeting_id TEXT PRIMARY KEY REFERENCES meetings (id) ON DELETE CASCADE,
        version INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        start_at TEXT NOT NULL,
        end_at TEXT,
        attendees TEXT NOT NULL DEFAULT '[]',
        origin TEXT NOT NULL CHECK (origin IN ('manual', 'screen', 'google')),
        ref TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS meeting_audio (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('system', 'mic', 'original')),
        rel_path TEXT NOT NULL,
        format TEXT,
        duration_ms INTEGER,
        bytes INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX IF NOT EXISTS meeting_audio_meeting ON meeting_audio (meeting_id);
      CREATE TABLE IF NOT EXISTS transcript_runs (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
        transcriber TEXT NOT NULL,
        language TEXT,
        state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed')),
        created_at INTEGER NOT NULL,
        finished_at INTEGER,
        sent_seconds REAL,
        error TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS transcript_runs_meeting ON transcript_runs (meeting_id);
      CREATE TABLE IF NOT EXISTS transcript_segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES transcript_runs (id) ON DELETE CASCADE,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        speaker TEXT CHECK (speaker IN ('me', 'them')),
        text TEXT NOT NULL,
        confidence REAL,
        suspect INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX IF NOT EXISTS transcript_segments_run ON transcript_segments (run_id, start_ms);
      CREATE VIRTUAL TABLE IF NOT EXISTS transcript_segments_fts USING fts5(text, content='transcript_segments', content_rowid='id', tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS transcript_segments_ai AFTER INSERT ON transcript_segments BEGIN
        INSERT INTO transcript_segments_fts (rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS transcript_segments_ad AFTER DELETE ON transcript_segments BEGIN
        INSERT INTO transcript_segments_fts (transcript_segments_fts, rowid, text) VALUES ('delete', old.id, old.text);
      END;
      CREATE TABLE IF NOT EXISTS meeting_notes (
        meeting_id TEXT PRIMARY KEY REFERENCES meetings (id) ON DELETE CASCADE,
        summary TEXT NOT NULL,
        decisions TEXT NOT NULL DEFAULT '[]',
        run_id TEXT NOT NULL,
        inbox_item_id TEXT,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS meeting_actions (
        meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
        number INTEGER NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('draft', 'pickle', 'mine')),
        status TEXT NOT NULL CHECK (status IN ('open', 'handing', 'running', 'done')),
        evidence_ms INTEGER,
        quote TEXT,
        pickle_session_id TEXT,
        reason TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (meeting_id, number)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS meeting_actions_pickle ON meeting_actions (pickle_session_id) WHERE pickle_session_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS meeting_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        transcriber TEXT NOT NULL DEFAULT 'apple',
        revision INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      INSERT OR IGNORE INTO meeting_settings (id) VALUES (1);
    `,
  },
  {
    // The user's own notes on a meeting (docs/meeting-mode-implementation.md). at_ms is where in the recording the memo was written; null
    // for one written after the meeting. The summarizer reads them with the transcript.
    version: 10,
    sql: `
      CREATE TABLE IF NOT EXISTS meeting_memos (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        at_ms INTEGER,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS meeting_memos_meeting ON meeting_memos (meeting_id, created_at);
    `,
  },
  {
    // Meeting mode step 2: calendar sync, briefings, auto-record, live candidates. The settings columns default to on, like the contract.
    // `user_edited` says the user changed a Google-origin event's title or attendees, so a calendar sync leaves it alone. `description` is the calendar event's text, kept only for the briefing. `meeting_dismissed_events`
    // remembers the Google events the user cancelled, deleted, or unlinked a meeting from, so a sync does not make them again. `live_candidates`
    // is the JSON list of promises the live transcript suggests. An inbox item's source keeps the meeting it opens (`source_meeting_id`).
    version: 11,
    sql: `
      ALTER TABLE meeting_settings ADD COLUMN calendar_sync INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE meeting_settings ADD COLUMN briefings INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE meeting_settings ADD COLUMN briefing_lead_minutes INTEGER NOT NULL DEFAULT 10;
      ALTER TABLE meeting_settings ADD COLUMN detect_calls INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE meeting_settings ADD COLUMN live_candidates INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE meeting_events ADD COLUMN user_edited INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE meeting_events ADD COLUMN description TEXT;
      ALTER TABLE meetings ADD COLUMN live_candidates TEXT NOT NULL DEFAULT '[]';
      CREATE TABLE IF NOT EXISTS meeting_dismissed_events (
        ref TEXT PRIMARY KEY,
        dismissed_at INTEGER NOT NULL
      ) STRICT;
      ALTER TABLE inbox_items ADD COLUMN source_meeting_id TEXT;
    `,
  },
  {
    // The calendar event's place and call link, kept only for the briefing (it says where the meeting is when they are given).
    version: 12,
    sql: `
      ALTER TABLE meeting_events ADD COLUMN location TEXT;
      ALTER TABLE meeting_events ADD COLUMN conference_url TEXT;
    `,
  },
  {
    // What the user tells about a meeting for its transcript and notes (names, roles, products, what it was for): its terms join the
    // transcriber's vocabulary and the whole text goes to the summary (2026-11-05).
    version: 13,
    sql: `
      ALTER TABLE meetings ADD COLUMN context TEXT;
    `,
  },
  {
    // Finished notes the user has not opened yet: the Hub's meeting list marks them and the menu bar counts them, the way new mail is
    // counted (2026-11-05). Meetings that were ready before this start read. The notes stopped going to the mailbox at the same time, so
    // `notes_item_id` and `meeting_notes.inbox_item_id` are only written by older Hosts.
    version: 14,
    sql: `
      ALTER TABLE meetings ADD COLUMN notes_unread INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // A meeting's memos become one Markdown text the user edits like the context (2026-11-05): the card still adds one memo at a time, as
    // one appended line. The old rows are folded into it, in order and with their times, and their table goes.
    version: 15,
    sql: `
      ALTER TABLE meetings ADD COLUMN memo TEXT;
    `,
    then: memoRowsToDocument,
  },
  {
    // On-device speaker diarization (2026-11-05): a transcript line can carry the number of the voice speaking, besides the track's
    // me/them. Older runs have none.
    version: 16,
    sql: `
      ALTER TABLE transcript_segments ADD COLUMN voice INTEGER CHECK (voice BETWEEN 1 AND 99);
    `,
  },
  {
    // Who a run's diarized voices are, as the user named them in the 전사 tab or `meeting-speaker` (2026-11-05): JSON
    // `[{ voice, name? , me? }]`, absent when none.
    version: 17,
    sql: `
      ALTER TABLE transcript_runs ADD COLUMN voice_names TEXT;
    `,
  },
  {
    // A meeting keeps its own attendee list (JSON, null while it follows its event's), and only Google calendar events are linked
    // (2026-11-06). An event Picky made by hand (`manual`, or read from a screen) on a recorded or imported meeting gives its attendees
    // to the meeting and goes; a planned meeting is its event, so those stay until they pass or are cancelled.
    version: 18,
    sql: `
      ALTER TABLE meetings ADD COLUMN attendees TEXT;
    `,
    then: handMadeEventsToAttendees,
  },
  {
    // The head commit whose CI was last seen passing in full (2026-11): auto-management hands a full pass over once per head.
    version: 19,
    sql: `
      ALTER TABLE github_followed_pr ADD COLUMN passed_ci_head TEXT;
    `,
  },
  {
    // How many voices the user told the diarizer to find in a meeting (2026-11): null while the meeting follows its attendee list, 0 when
    // the user chose to let the diarizer count.
    version: 20,
    sql: `
      ALTER TABLE meetings ADD COLUMN speaker_count INTEGER;
    `,
  },
  {
    // The head commit whose conflict with the base branch was last raised (2026-11): auto-management hands a conflict over once per head.
    version: 21,
    sql: `
      ALTER TABLE github_followed_pr ADD COLUMN conflicted_head TEXT;
    `,
  },
  {
    // What the user wants every meeting briefing to look into, in their own words (2026-11): a briefing with it is gathered by a Task.
    version: 22,
    sql: `
      ALTER TABLE meeting_settings ADD COLUMN briefing_instructions TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // A meeting's materials (2026-11): links Picky read and boiled down, and texts the user wrote, for its briefing and its notes.
    // `text_by` says who wrote `text` (picky or user). Only the text is kept, never the document.
    version: 23,
    sql: `
      CREATE TABLE IF NOT EXISTS meeting_materials (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
        origin TEXT NOT NULL,
        url TEXT,
        title TEXT NOT NULL,
        state TEXT NOT NULL,
        text TEXT,
        text_by TEXT,
        failure TEXT,
        read_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS meeting_materials_meeting ON meeting_materials (meeting_id, created_at);
    `,
  },
  {
    // The Vault's API token items and their use records (docs/vault-implementation.md 4). Values are never stored here: the app keeps them
    // in the Keychain. `name_key` is the item name lower-cased, so names are unique without regard to case. `target` is JSON. A use
    // record names its item by id and by the name it had then, and is kept after the item is removed (it is the audit trail).
    version: 24,
    sql: `
      CREATE TABLE IF NOT EXISTS vault_items (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        target TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        subject TEXT NOT NULL,
        approval TEXT NOT NULL,
        notify_seconds INTEGER NOT NULL,
        ask_timeout_seconds INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_used_at INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS vault_uses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL,
        item_name TEXT NOT NULL,
        requester_kind TEXT NOT NULL,
        requester_session_id TEXT NOT NULL,
        requester_label TEXT,
        route TEXT NOT NULL,
        target TEXT NOT NULL,
        approval TEXT NOT NULL,
        outcome TEXT NOT NULL,
        detail TEXT,
        at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS vault_uses_item ON vault_uses (item_id, id);
    `,
  },
  {
    // The Vault's web logins (docs/vault-implementation.md 10.3): a login's one-time code settings. NULL means no seed is registered on this
    // Mac for the item. `target` now holds a token's or a login's shape, told apart by `kind`. Use records already have a `route` column.
    version: 25,
    sql: "",
    // `ADD COLUMN` has no `IF NOT EXISTS`, and a file that is migrated again from an older version number (the tests do it) already has the column.
    then: (db) => {
      const columns = db.prepare("PRAGMA table_info(vault_items)").all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "otp")) db.exec("ALTER TABLE vault_items ADD COLUMN otp TEXT");
    },
  },
  {
    // A browser fill's use record keeps which secrets it put in (JSON array of `password` and `otp`), so the app can word it without parsing
    // `target`, which now holds only the page. NULL for a record written earlier and for the other routes.
    version: 26,
    sql: "",
    then: (db) => {
      const columns = db.prepare("PRAGMA table_info(vault_uses)").all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "secrets")) db.exec("ALTER TABLE vault_uses ADD COLUMN secrets TEXT");
    },
  },
  {
    // Where an imported Vault item came from (docs/vault-implementation.md 11.7): JSON `{ kind, label? }`. NULL for an item added by hand and
    // for one that existed before; the Hub page groups the imported, turned-off ones by it.
    version: 27,
    sql: "",
    then: (db) => {
      const columns = db.prepare("PRAGMA table_info(vault_items)").all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "source")) db.exec("ALTER TABLE vault_items ADD COLUMN source TEXT");
    },
  },
  {
    // The title of the main agent's Task that used a Vault item (docs/vault-implementation.md 15). NULL for the main agent itself, a Pickle,
    // and every record written earlier.
    version: 28,
    sql: "",
    then: (db) => {
      const columns = db.prepare("PRAGMA table_info(vault_uses)").all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "requester_task")) db.exec("ALTER TABLE vault_uses ADD COLUMN requester_task TEXT");
    },
  },
  {
    // The user's note on when to use a Vault item, which agents read (docs/vault-implementation.md 16). NULL for an item without one and
    // for every item that existed before.
    version: 29,
    sql: "",
    then: (db) => {
      const columns = db.prepare("PRAGMA table_info(vault_items)").all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "note")) db.exec("ALTER TABLE vault_items ADD COLUMN note TEXT");
    },
  },
  {
    // A meeting keeps its own place (NULL while it follows its event's, '' when the user cleared it), like its attendee list.
    version: 30,
    sql: `
      ALTER TABLE meetings ADD COLUMN location TEXT;
    `,
  },
  {
    // `series_ref` is the recurring event an event is an occurrence of. `meeting_excluded_series` holds the recurring events the user
    // took out of meeting mode: the calendar sync plans no meeting for them. Unlike a dismissed event it is kept until the user takes it back.
    version: 31,
    sql: `
      CREATE TABLE IF NOT EXISTS meeting_excluded_series (
        ref TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        excluded_at INTEGER NOT NULL
      ) STRICT;
    `,
    then: (db) => {
      const columns = db.prepare("PRAGMA table_info(meeting_events)").all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "series_ref")) db.exec("ALTER TABLE meeting_events ADD COLUMN series_ref TEXT");
    },
  },
  {
    // An action says who does it (`owner`, and `owner_name` for someone else) instead of a `kind` that mixed the doer with how a Pickle
    // works. The old kinds say nothing reliable about the doer, so every action written earlier is `unknown`. SQLite cannot drop a column
    // with a CHECK, so the table is built again.
    version: 32,
    sql: "",
    then: (db) => {
      const columns = db.prepare("PRAGMA table_info(meeting_actions)").all() as Array<{ name: string }>;
      if (columns.some((column) => column.name === "owner")) return;
      db.exec(`
        CREATE TABLE meeting_actions_owned (
          meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
          number INTEGER NOT NULL,
          title TEXT NOT NULL,
          owner TEXT NOT NULL CHECK (owner IN ('me', 'other', 'unknown')),
          owner_name TEXT,
          status TEXT NOT NULL CHECK (status IN ('open', 'handing', 'running', 'done')),
          evidence_ms INTEGER,
          quote TEXT,
          pickle_session_id TEXT,
          reason TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (meeting_id, number)
        ) STRICT;
        INSERT INTO meeting_actions_owned (meeting_id, number, title, owner, status, evidence_ms, quote, pickle_session_id, reason, updated_at)
          SELECT meeting_id, number, title, 'unknown', status, evidence_ms, quote, pickle_session_id, reason, updated_at FROM meeting_actions;
        DROP TABLE meeting_actions;
        ALTER TABLE meeting_actions_owned RENAME TO meeting_actions;
        CREATE INDEX IF NOT EXISTS meeting_actions_pickle ON meeting_actions (pickle_session_id) WHERE pickle_session_id IS NOT NULL;
      `);
    },
  },
  {
    // Briefings are written only when the user asks unless `briefing_auto` is on (2026-11-20). Off for everyone, existing users included:
    // the user chose asking as the default.
    version: 33,
    sql: "",
    then: (db) => {
      const columns = db.prepare("PRAGMA table_info(meeting_settings)").all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "briefing_auto")) db.exec("ALTER TABLE meeting_settings ADD COLUMN briefing_auto INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    // Virtual meetings (docs/virtual-meeting-implementation.md 6.1). A meeting with `virtual_mode` is a virtual one: `meetings.source` keeps
    // `recorded` (its CHECK predates `virtual`, and building the table again is not worth it) and the store reads it back as `virtual`. The
    // persona columns hold the persona as the meeting started with it; `last_turn` is the last utterance the Host wrote. A virtual meeting's
    // notes carry the persona's `feedback`. `meeting_personas` is the user's list; whether its starting six were taken is in `host_meta`.
    version: 34,
    sql: `
      CREATE TABLE IF NOT EXISTS meeting_personas (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        opens TEXT NOT NULL CHECK (opens IN ('persona', 'me')),
        feedback TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `,
    then: (db) => {
      const add = (table: string, column: string, definition: string): void => {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (!columns.some((existing) => existing.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      };
      add("meetings", "virtual_mode", "TEXT CHECK (virtual_mode IN ('pushToTalk', 'handsFree'))");
      add("meetings", "persona_id", "TEXT");
      add("meetings", "persona_name", "TEXT");
      add("meetings", "persona_description", "TEXT");
      add("meetings", "persona_opens", "TEXT");
      add("meetings", "persona_feedback", "TEXT");
      add("meetings", "paused_by_silence", "INTEGER NOT NULL DEFAULT 0");
      add("meetings", "last_turn", "INTEGER NOT NULL DEFAULT 0");
      add("meeting_notes", "feedback", "TEXT");
    },
  },
  {
    // Calendar events kept in Picky itself (`local-calendar-store.ts`). A timed event has its two instants; an all-day one has its first and
    // last day as dates, so it does not move when the Mac's time zone changes.
    version: 35,
    sql: `
      CREATE TABLE IF NOT EXISTS local_calendar_events (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        all_day INTEGER NOT NULL CHECK (all_day IN (0, 1)),
        start_at INTEGER,
        end_at INTEGER,
        first_day TEXT,
        last_day TEXT,
        location TEXT,
        notes TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK (CASE all_day
          WHEN 0 THEN start_at IS NOT NULL AND end_at IS NOT NULL AND end_at > start_at
          ELSE first_day IS NOT NULL AND last_day IS NOT NULL AND last_day >= first_day END)
      ) STRICT;
    `,
  },
];

export class PickyDatabase {
  readonly db: DatabaseSyncType;

  constructor(readonly file: string) {
    if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file, { timeout: 2_000 });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  /** The highest migration applied. */
  version(): number {
    const row = this.db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number | null } | undefined;
    return row?.version ?? 0;
  }

  /** Runs `work` in one transaction: every statement or none. */
  transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  private migrate(): void {
    this.db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL) STRICT");
    const applied = this.version();
    for (const migration of MIGRATIONS) {
      if (migration.version <= applied) continue;
      this.transaction(() => {
        this.db.exec(migration.sql);
        migration.then?.(this.db);
        this.db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(migration.version, Date.now());
      });
    }
  }
}
