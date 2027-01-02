# Picky User Manual

<!-- Published on https://picky.day/docs/manual/ (picky-day/src/integrations/picky-content.mjs splits it at each "## N." heading). Keep it user-facing. -->

Picky is a Mac app for asking about what is on your screen. When you're stuck on a busy screen, mark what you mean and ask by voice or text, then read the answer next to the spot you need. Hand off longer work, such as comparing documents, and keep working while it runs. Follow progress, check results, give further instructions, or stop a task when you need to.

Work runs on your Mac, and conversations are saved there. Your chosen AI and voice services and tools may still send data over the network and require sign-in or payment. When you make a request, Picky can include screen context according to your permissions and settings. While showing screen annotations, it may capture again to check whether the screen has changed. During a step-by-step guide, Picky captures the screen again after each step and sends it with the next request. When Picky operates an app for you, it reads that app's window as text and sends it to your AI service.

This document describes the current user-facing behavior: menu bar usage, shortcuts, HUD interactions, Pickle controls, and settings.

## 1. First launch and prerequisites

Picky is menu-bar-first. On launch, click the Picky icon in the macOS menu bar to open Picky Hub, its regular macOS workspace window. Picky appears in the Dock and app switcher only while that Hub window is open.

Picky runs on Apple silicon Macs with macOS 14.2 or later. Intel Macs are not supported.

A new install opens a dedicated setup screen with three steps: connect an AI account, grant permissions, and try a first request. Setup connects a ChatGPT Plus or Pro account or a Claude Pro or Max account; you sign in to that service in your browser and do not need a separate Picky account. If the browser cannot finish the ChatGPT sign-in, choose **Sign in to ChatGPT with a code**. After an account connects, setup separately checks that a usable model is available; **Check again** repeats that check. A successful model check does not guarantee remaining subscription quota. Settings and Help remain available during setup.

Existing installations keep their settings and do not repeat the practice. If a required permission is later revoked or no usable AI account is left, starting a desktop request opens the missing setup step before capturing or sending anything. Naming is optional and comes later. Change the main agent's name in **Settings → Accounts and agents → Main agent**, or choose **Change name** from the conversation's **…** menu. Picky remains the product name.

You do not need to install Pi separately. If the Pi CLI on this Mac is already signed in to Claude or ChatGPT when you first open Picky, Picky copies that sign-in and setup skips the account step. If you already use Pi, see [Plugins](#24-plugins) for shared settings and custom-agent setup.

Required items:

| Item | Why Picky needs it |
| --- | --- |
| Microphone | Captures Push to Talk voice input, and your side of a recorded meeting. |
| Accessibility | Enables global shortcuts, capture interactions, and operating an app when you ask Picky to (shown as **Device Control and Data Access** in System Settings on macOS 27 and later; setup uses the name your Mac shows). |
| Screen Recording | Captures screenshots for context, and the other side's audio when you record a meeting (shown as **Screen & System Audio Recording** in System Settings on macOS 15 and later). |
| Screen content | Confirms Picky can read the screen. The row stays visible but becomes actionable only after Screen Recording is granted. |
| Apple Speech Recognition | Required while Apple Speech, the default transcription provider, is selected, and for meeting transcription on this Mac (the live transcript while recording always uses it). Other providers do not require this permission. |

Microphone and Apple Speech Recognition ask with the macOS prompt, or open the matching settings pane. For Accessibility and Screen Recording, Picky opens the right list in System Settings and places a small panel with the Picky app on that window: drag the app from the panel to the list, or add it with the **+** button under the list, then finish allowing it there. Picky notices the permission by itself and returns you to where you started. **Back to Picky** on the panel, or **Cancel** on the permission's row, stops without changing anything. The same panel opens from the Dashboard's setup card and from Settings ([13.7](#137-screen-overlays-notifications-and-privacy)).

A failed screen-content check stays visible so you can retry. Screen Recording normally works without a restart; if you allowed it in System Settings and nothing changed in Picky, setup offers a restart, with confirmation before quitting.

**Open Picky at login** is on by default for a new install. You can change it on the ready screen or later in **Settings → General**. Existing choices are preserved.

Once setup is ready, open the bundled sample page in your browser or skip the practice. The page contains a fictional Seoul travel note. Open Quick Input with your configured shortcut, check the screens included with the request, and explicitly send a request such as “Summarize this page in three lines.” Opening the page does not send anything. Only a matching successful reply completes the practice, not the send acknowledgement.

Choose **View in conversation** to return to that reply in the saved conversation. Closing or reopening Picky never resends an unfinished practice. After a failed or interrupted request, check the conversation before sending again; retrying opens the sample so you can review and capture the current screen again. After setup, **Conversation** is Hub's default page.

## 2. Picky Hub

Click the Picky menu bar icon to open Hub. It is a resizable macOS window with a sidebar, not a transient companion panel.

Hub behavior:

- Hub remembers its size and position. Opening a closed Hub from the menu-bar icon on another display centers it on that display; if that display is showing a full-screen app, Hub opens on another display instead.
- Summoning an already open or minimized Hub brings it forward without moving it, even when you click the menu-bar icon on another display. The selected page and each visited page's scroll state stay as you left them when you close and reopen Hub, until Picky quits.
- Close Hub with the title-bar close control or `Cmd + W`. This closes the window, not Picky or its Pickles.
- Read-only descriptions, paths, and errors can be selected and copied. In statistics tables only the first column (Pickle titles, model names) can be selected; hover any other cell to see its value in a tooltip. Chart axes, legends, captions, and refresh times are not selectable. Navigation labels, buttons, and clickable cards keep their normal interaction instead of starting text selection.
- Picky's own windows (Hub and the HUD dock) are captured along with the rest of the screen, so the model can see the Picky UI that is visible.

### 2.1 Sidebar pages

Hub has thirteen pages. The Picky wordmark at the top of the sidebar opens **Dashboard**; the other twelve are sidebar rows, listed here in sidebar order:

- **Dashboard**: what needs you and what is coming, on one page. An update card appears when a new Picky version is ready, and a card with the cause and a way out (usually **Try again**) appears when Picky's local service cannot start (see [14.10](#1410-when-something-goes-wrong)). While setup is unfinished, a card lists what is missing: permissions, an AI account, or a `picky` shell command that points at another copy of Picky (**Reinstall**). **Needs attention** lists questions waiting for your answer, scheduled jobs that can't run, memory suggestions waiting for review, and an expired service sign-in, each with a button that opens it. Below them are **Your days with Picky** (the same daily streak and activity calendar as Statistics **Rhythm**, with a **View statistics** link, and your newest or next medal), **Coming up** (the next run of up to three scheduled jobs in the next 7 days, with **View calendar**), guide previews, the web access state with its paired devices while web access is on, up to four recommended plugins (plugins you have not installed yet come first), and **Copy share link**.
- **Conversation**: the Picky main-agent timeline and composer. See [2.3](#23-conversation).
- **Inbox**: follow-ups you asked for, updates from scheduled jobs, and results you asked to keep. See [2.9](#29-inbox).
- **Meetings**: meetings you recorded and recordings you imported, with their notes, action items, and transcripts. See [2.10](#210-meetings).
- **Guides**: step-by-step guides bundled with the app, so they work offline. Opening a card steps through its animations and screenshots with **Previous** and **Next** (or the arrow keys). Animations play unless Reduce Motion is on; the play button switches them either way. The same guides are on the website in [English](https://picky.day/guides/) and [Korean](https://picky.day/ko/guides/).
- **Statistics**: four local tabs. **Rhythm** (the first tab) shows your daily streak and activity calendar, then hour-of-day patterns, work types, and per-Pickle records filtered by period (**Last 7 days** ends today) and project. **Badges** has 31 badges in two sections. **Picky** badges (12) count talking to Picky, days in a row you talk to it, voice and Quick Input requests, on-screen guides, spoken replies, finished Tasks, Pickles Picky handed work to, alarms, review comments, requests from your phone, and requests with screen context; most of them count only activity this Mac recorded, with no backfill from older history. **Pickle** badges (19) come from your whole Pickle history. Each badge has bronze, silver, and gold medals with rising targets, and the tab shows your next goal. Click a badge to see what each medal takes and when you earned it. Medals you earned stay even if older history is no longer available. **Pickle Hall of Fame** totals changed files, results, tool runs, and subagents, and lists the all-time leading Pickles, which you can open in the HUD. **AI usage** shows plan limits and token usage for the last day, 7 days, or 30 days. Usage is split by who spent it: Picky (labeled with the name you gave it), Pickles (with the subagents they start), Tasks Picky ran, scheduled jobs, and memory cleanup; the owner menu narrows the view to one of them. Under the total and each owner's tokens, and when you hover a point on the usage chart, the tab shows what that usage would cost at API list prices, in US dollars: the cost Pi recorded with each reply, or the model's list price for older records. It is an estimate; usage covered by a Claude or ChatGPT subscription is not billed this way, and models without a known price add no amount. The tab also shows the **Cache hit rate**: the share of input tokens read from the prompt cache, with cache read and write totals, a daily chart, and a rate per model. Models that never use the cache show —, and older records that do not separate cache reads from writes are left out of the rate. Every tab ends with the time of the last refresh and a **Refresh** link. Automatic work classification is optional and is controlled in **Hub → Settings → Notifications, permissions, and privacy**.
- **Plugins**: two tabs, **Extensions** and **Skills**. Each starts with recommended catalog plugins you have not installed, then lists everything Pi loads from your Pi folder with an on/off switch for each, and ends with what one project folder adds. Changes apply to the main agent and live Pickles automatically. See [2.4](#24-plugins).
- **Integrations**: the services you sign in to with your own account (Notion, Google Workspace, Gmail, GitHub), then your MCP servers, on one page. See [2.5](#25-integrations).
- **Vault**: web logins, one-time codes, and API tokens for agents to use, with per-item controls and use records. See [2.11](#211-vault).
- **Memory**: the memories Picky and Pickles keep using across conversations, and automatic memory cleanup. See [2.6](#26-memory).
- **Calendar**: meetings, events, and scheduled jobs in one calendar, by **Day**, **Week**, or **Month**. **Add Event** adds an event without Google: a title, a start and end or whole days, a location, and notes. It is kept in Picky on this Mac only and is never copied to Google Calendar or another service; it does not repeat, invite guests, or notify you when it starts, and it cannot be recorded or made a meeting. Click it for its details, **Edit**, and **Delete** (asks first; deleting cannot be undone). An all-day event stays on its dates when you change time zones. Events kept in Picky are filled with a gray bar and marked with a square; Google Calendar events are outlined and marked with a dot, and the details say where an event is kept. The main agent and `picky calendar-add` add the same events: when you ask for an event without saying where, it goes to Google Calendar if that is connected and to Picky if not. With Google connected in **Integrations**, every event in the shown period appears, meeting or not, since a title or a guest list does not say which events are meetings; Picky reads them when the page opens and every 30 seconds while it stays open, and does not save them. A meeting Picky keeps (planned, recorded, or imported) replaces its own event, so nothing appears twice; a recording that is linked to no event offers the event it overlaps (**Link to This Event**), and Picky never links them on its own. The toolbar shows the next meeting or event. **Week** places meetings and events by their time and length, and one that runs past midnight shows on each day it covers; events you declined are struck through, events you have not answered or answered Maybe get a dashed edge, and back-to-back events whose titles differ only at the end (`CTO 1:1 - Minji`, `CTO 1:1 - Sam`) show the differing part first. Click an item to open its details in a panel beside the calendar (a popover when the Hub window is narrow); **↑** and **↓** step to the previous or next item, and **esc** closes it. Click an upcoming meeting to see its guests, place, video link, and your response, turn **Record when it starts** on or off, **Start recording** (from 10 minutes before a meeting or event starts until it ends), open its briefing, or open it on the Meetings page. Click a recorded meeting to see how many to-dos are left and open it on the Meetings page. Click a Google Calendar event to **Start recording**, or **Make It a Meeting** before it starts so it gets a briefing and can record on its own (the same as `picky meeting-plan`); `picky meeting-calendar` lists the same events. Without Google connected, or while it cannot be read, the calendar still shows meetings, the events kept in Picky, and jobs; it offers **Connect Google Calendar**, or **Try Again**. Scheduled jobs come from Cron, which is part of Picky; while Picky is still setting it up, the calendar shows meetings and events and says so above them. Jobs stay off the time grid: in **Week** they sit in one **Scheduled jobs** line under it with the number of runs and failures, folded unless something failed. Opened, it lists each recurring job on its own row and the one-time jobs together, and each day shows **Completed**, **Sent to chat** (a session-scoped job handed its prompt to a Pi session; the result is in that conversation), **Failed**, and planned runs; **Checked only** means the job's pre-run check found nothing to do, and **Off schedule** marks a run on a day the job is not scheduled, usually a catch-up after the Mac slept. A job whose name is an identifier (`pr-group-hourly-check`) is shown by its prompt's first heading. **Day** shows the day's meetings and events on a strip, then lists them beside the day's jobs, and **Month** lists up to three meetings or events a day (with four or more, two and **+N more**, which opens the day) and marks days with a failed run. Click a job's day to read or copy the instructions of that run. Create or change schedules by talking to Picky in **Conversation**. A job that can't run (its working folder is missing, or its pre-run check failed 3 times in a row) leads the jobs lane in red, with its failing days marked and its later runs as **Blocked**. Its details show the folder, the check, and the latest error. From there, **Recreate folder and resume** creates an empty folder at the missing path (deleted files and git worktrees are not restored), **Delete job** removes the job after confirmation (a running job can't be deleted; its conversation and past runs stay), and **Ask Picky why** sends the job's settings and latest error to the main agent and asks it to check with you before changing or deleting the job.
- **Remote access**: the web app, which opens Picky in a browser on this Mac and pairs your phone to the same sessions, and messengers (Telegram), which carry the Picky conversation to a chat app. See [15](#15-web-access-this-macs-browser-and-your-phone) and [15.6](#156-telegram).
- **Settings**: grouped controls for Picky's behavior, accounts, local data, and diagnostics. See [2.7](#27-settings) and [13](#13-settings-reference).

Closing a guide, plugin detail, or settings confirmation returns keyboard focus to the control that opened it. With macOS **Keyboard navigation** enabled, press Space to activate that control again.

Long work-history and model-usage tables scroll within their own area. Scroll inside a table to reach later rows; wide tables also scroll horizontally.

### 2.2 Plan limits

The top of **Statistics → AI usage** shows a **Plan limits** card for each Claude or ChatGPT subscription Picky is signed in to. Signed-out providers and free plans do not appear. With several accounts connected for a provider, the card's bars belong to the account in use, and **Other accounts** below lists the rest with what each has left and a **Switch** button. When the account in use has 10% or less of its session limit left, the account with the most session left (more than 30%) gets the highlighted button; Picky never switches by itself.

- Each card shows the 5-hour **Session** and **Weekly** limits with their reset times, the number of available **Limit resets**, and **Status** and **Dashboard** links to the provider's pages. When ChatGPT reports Codex credits, its card shows the balance and whether you can use credits after reaching your plan limit. A plan with only a weekly window shows **No data** for Session. When Claude gives a model its own weekly allowance, such as Fable, that model gets its own bar and its own count of resets, apart from the weekly ones.
- **Remaining | Used** above the cards switches every card, the menu bar item, and the HUD popover between what is left ("80% left", the default) and what was used ("20% used"). Bars fill with the share shown.
- A tick on each bar marks where an even pace until the reset would be by now. **Ahead of pace** appears when the remaining share is more than 5 points below that pace, in either view.
- Picky checks every 5 minutes; **Refresh** checks immediately. If a check fails, the card keeps the last values dimmed and says how old they are.
- **Show in menu bar** adds that provider to a single usage item right of the Picky icon, showing each pinned logo with its session and weekly share in the view chosen above the cards. Clicking anywhere on the item opens Plan limits.
- The limits come from the providers' undocumented usage endpoints and may show **No data** if a provider changes them.

### 2.3 Conversation

**Conversation**, the first sidebar page, is the Picky main-agent chat. Review prompts and replies, send a direct message from the bottom composer, or open the **…** menu for **New conversation**, **Copy resume command**, and **Change name**. Direct messages capture current desktop context through the same local-first flow as voice and Quick Input. Your messages show the screenshots they sent below them, the same way as in a Pickle conversation card (see [8](#8-pickle-conversation-card)).

Picky's background Tasks and its questions about handing work to a Pickle appear inside the conversation, in the turn where they started (see [5.2](#52-tasks-and-pickle-choices)). A Task block follows the reply in which Picky started it; a question follows what Picky said right before asking. When a waiting question has scrolled out of view, a bar above the composer shows it with **Answer**, which scrolls back to it.

After a Pickle handoff, its card follows the real task status and offers **Open Pickle**, where the reply, links, and files are all in one place. The card updates even when completion notifications are off; its macOS notification setting is independent of completion reports to the main agent.

After the first practice reply, an optional card leads to voice guidance. Opening it does not send a request or create a Pickle.

Once the conversation has a session file, the **…** menu includes **Copy resume command**, which copies `cd <cwd> && pi --session <file>` so you can continue the same session in your own shell.

### 2.4 Plugins

Plugin installation is opt-in. If you also use Pi in a terminal, Picky shares its plugins and settings in `~/.pi/agent` by default, or the `PI_CODING_AGENT_DIR` configured in Settings/environment. Changes to shared plugins and settings affect Pi in your terminal too.

If an existing custom agent declares `runtime: claude`, remove that field before running it in Picky. Claude models remain available through Pi's Anthropic provider.

The **Extensions** and **Skills** tabs each have three parts. Search covers all of them by name, description, command, or path.

- **Recommended**: catalog plugins you have not installed, with their description, category, and provider. Filter by category, open the details for use cases and any one-time setup, or **Install**. When you have installed them all, the section says so in one line.
- **Installed**: everything Pi loads from your Pi folder, grouped as **Recommended by Picky** (catalog and bundled plugins), **Packages you installed** (npm or git packages added another way, for example with `pi install`), and **Your folder** (folders in `~/.pi/agent/extensions`, `~/.pi/agent/skills`, or `~/.agents/skills`). The switch turns one off or back on without deleting files; it writes the same setting as `pi config`, so Pi in your terminal applies it after `/reload`. The **…** menu has **View details**, **Update** when a newer version exists, **View scheduled jobs** and **Set up background scheduling** for Cron, **Show in Finder**, and removal: **Remove** uninstalls a package through Pi's package manager, and **Move to Trash** moves one of your own folders to the Trash. Both ask first.
- **Folder-only**: skills and extensions a project folder adds, such as a repository's `.agents/skills`. They load only when working in that folder. Choose among your default, pinned, and recent Pickle folders that have such files; change them by editing the folder's files.

The details of an installed package or folder show what it adds (commands, tools, events, or skills, as the main agent's session registered them), where it lives, and who loads it. An extension that failed to load in that session shows **Failed to load** with Pi's error, and a line at the top of the tab leads to it; after fixing it, choose **Reload** from its menu. A skill that shares its name with another shows **Not used** and which skill Pi uses instead.

When you launch a new Picky build, it updates bundled skills you already installed. It does not install optional skills you skipped. Automatic updates and **Update All** leave locally edited copies alone. In **Hub → Plugins**, compare your changes or open `SKILL.md` before deciding whether to replace an edited copy with the bundled version.

When a recommendation changes for a plugin you already have, Hub shows why and offers a replacement. People who have **Generative UI** installed see **Excalidraw** recommended for visualization work. Install the replacement first, then confirm removal of the old plugin if you want to switch; Picky does not remove it automatically. When Picky already includes what a plugin adds (**Ask user question**, **Auto name**, **Enhanced Bash**, **Subagent**, **Bash Async**, **Memory Layer**), the card names no replacement and only suggests removing the plugin; these are not offered to people who have not installed them. **Keep using** hides that recommendation across app restarts, while the reason remains in the plugin's details. Retired plugins remain manageable for existing users but are hidden from new installations.

The catalog includes tools such as delayed actions, a to-do list, clipboard access, and cross-agent bridges. It also includes:

- **Cron** schedules jobs on your Mac. It is part of Picky: Picky installs it and sets up its background service shortly after launch (it retries while you are offline), and you cannot remove it or turn it off, so its row shows **Required by Picky** instead of a switch. If another package or folder already provides Cron's `cron` tool, Picky leaves Cron uninstalled so no tool loads twice; the **Calendar** says so, lists that copy, and offers **Remove duplicates** when Picky can remove it. Cron is not listed among the plugins to install. No separate Pi installation is needed. While Picky is running, a scheduled job runs inside Picky with the accounts and model Picky uses; a job set to its own model runs inside Picky too, on that model. After you quit Picky the same holds while its work keeps running in the background (**Keep running after quitting**, on by default in installed release builds); with that off, or after **Quit and Stop Background Work**, the job still runs on its own. Use **Set up background scheduling** only when you want to change the folder it uses, after scheduled work has stopped. Updating lets active jobs finish before replacing the scheduler and does not start a scheduler you had stopped. **View scheduled jobs** opens the Hub **Calendar**.
- **Memory Layer** is the plugin Picky's memory came from. Memory is part of Picky: the main agent, every Pickle, and Tasks have the `memory_remember`, `memory_recall`, `memory_list`, and `memory_forget` tools without it, on the same memories. The plugin is not offered; where it is installed, Hub suggests removing it, which keeps your memories. Keep it if you also use the Pi CLI, which gets its memory tools from it. See [2.6](#26-memory).
- **Web Access** (`web_search`, `fetch_content`), **VCC Compaction**, and skill packages: **Skill Creator**, **Excalidraw**, **tmux Terminal**, **A4 Word**, **Hairline**, and **Rigorous Engineering**. Skills install as npm Pi packages. Some depend on local tools such as tmux or Chrome; their detail dialog lists what to set up the first time. **Rigorous Engineering** installs six skills for code work together: principles to judge by, and procedures for fixing a bug, refactoring, performance work, settling a design before code, and checking what a change could break elsewhere. It is published once in Korean and once in English, with the same skill names. The catalog offers the edition in Picky's language, and once you have one edition it does not offer the other, even after you change Picky's language. Hub turns the six skills on and off as one set. **Chrome DevTools** is not offered, because Picky operates Chrome pages itself with the same engine ([16](#16-operating-mac-apps)); where it is installed, Hub recommends the Picky Chrome skill in its place.

**Subagents** let a Pickle hand part of its work to another agent: an implementer, a reviewer, a verifier, and so on. They are built in and on by default. The installed list on the **Extensions** tab has a **Subagents** row with a switch and a **Role settings** button. Turning the switch off removes the subagent tool from Pickles; a Pickle that is already open picks the change up through the same automatic reload as a plugin install.

**Role settings** lists the roles a Pickle can delegate to. Picky ships five: `worker` (implementation), `reviewer` (code review), `verifier` (tests and other evidence), `challenger` (counter-arguments), and `searcher` (research). For each role you choose a reasoning level, **Fast**, **Balanced**, or **Powerful**, and can edit its instructions. A level uses the model set for it under **Settings → Accounts and agents → Models → Task models**, so roles never name a model themselves. **Add role** creates a role of your own with a name, one sentence on what it handles, a level, and instructions. Any role can be deleted, built-in ones too; a deleted built-in role appears under **Deleted built-in roles** with **Bring back**, and **Restore default** drops your edits to one. Role files under `~/.pi/agent/agents` are not used by Picky; a project's own `.pi/agents` or `.claude/agents` folder still is.

For document work, open **Hub → Plugins → Skills** and install just the skills you need for PDFs, spreadsheets, presentations, documents, reusable templates, or interactive visualizations.

Three skills come with subagents and are installed for you: **self-healing** (review, fix, and review again, twice at most), **stress-interview** (a verifier, a reviewer, and a challenger check one change in parallel), and **dynamic-workflow** (split a long task across subagents with separate agents doing and checking the work). The **Skills** tab lists them in a **Subagents** group, each with its own switch. While subagents are off the group says so and offers **Turn on subagents**.

Before installing, Hub checks your Pi directory for another copy that registers the same tool or skill name, such as a local extension folder or a different npm package. If it finds one, nothing is installed and the card shows a **Duplicate** badge with the conflicting paths. **Remove duplicates** uninstalls the duplicate npm packages and moves duplicate local folders to the Trash; anything it cannot remove is listed for manual cleanup. An already installed plugin with a duplicate shows the same badge, because Pi may use only one copy or load both.

When an install, update, or removal fails, Hub shows a short explanation of the cause instead of raw npm output.

A successful install, update, or removal applies to the main agent and every live Pickle without a manual reload. Idle sessions reload right away; a session that is working reloads when its current turn ends, so no work is aborted. Follow-ups sent while a reload is waiting are delivered after it; steers stay in the current turn. If a reload fails or times out, sessions keep the previous plugins and Hub shows the error with **Try again**.

Hub checks for newer versions of installed packages, including ones outside the catalog, when the Plugins page or Dashboard opens, and checks again on a later visit once the previous result is more than 10 minutes old. When an installed, non-pinned plugin has an update available, **Update** appears with its other actions. Plugins with updates, including bundled plugins replaced by a Picky update, are also listed together above the Plugins tabs with their current and new versions. **Update All** updates them one at a time; a failed update stays listed with its error and **Try again** while the rest continue.

Before updating Memory Layer or Cron outside Hub:

1. Let scheduled work finish, then stop the scheduler and any Pi sessions using these plugins, including separate terminal sessions.
2. Back up your memory, conversation, and schedule data.
3. Update the plugins, then reopen the sessions that use them. If you changed the plugin location or Pi folder, configure the scheduler with **Set up background scheduling** before starting scheduled work again.

Restarting Picky does not stop separate Pi terminals or a separately running scheduler. Updating plugin files alone does not update copies already running in those processes.

When you stop the main agent's reply in progress (the **Stop** pill, Escape twice, or starting Push to Talk over it), scheduled messages to the main conversation wait until your next request is accepted. If you stop it without sending a request, those messages wait until you send another request or start a new conversation.

### 2.5 Integrations

The **Integrations** page lists everything Picky connects to outside your Mac. It starts with **Services**, then **MCP servers**, on one scrolling page.

#### Services

Service cards connect **Notion**, **Google Workspace** (Calendar, Docs and Sheets, Drive), and **Gmail** with your own account. Click **Connect** and sign in in the browser; the main agent and Pickles can then find, read, and work with your documents and events. Tasks, which run without you there, can only read: Docs, Sheets, your calendar, and the list of Drive files Picky can see. A scheduled job's run can also search and read Gmail, but only while **Confirm before Gmail actions** is off; Picky's other Tasks never use Gmail. Sign-in details stay on this Mac. Notion connects through its official MCP server, so it is managed by its card and not listed again under MCP servers. For Google Workspace, choose which services to allow; **Change items** adjusts them later. Gmail connects through an OAuth client in your own Google Cloud project, because Google restricts mail access for apps many people share: on the Gmail card choose **Set Up**, then let a Pickle create the client in Chrome or follow the four steps yourself and drop the downloaded client file. **Confirm before Gmail actions** on a connected Gmail card (off by default) makes Picky ask before each Gmail search, read, or draft; a scheduled job, which has no one to ask, is refused instead. **Change App** swaps the saved OAuth client while Gmail is not signed in, and the card reads **Needs setup again** when Google stops accepting it.

Each card lists example requests; once the service is connected, pressing one puts it in the conversation field without sending it. A connected card has **Disconnect**, which asks first: Notion is signed out, and Google Workspace and Gmail access is revoked with Google. When a sign-in expires the card shows **Reconnect needed** with **Reconnect**, and the Dashboard lists it under **Needs attention**. A service that offers its own MCP server, such as Linear or Sentry, is added under **MCP servers** below.

#### GitHub

The **GitHub** card sits with the service cards but works differently: it connects through the `gh` command-line tool and watches the pull requests (PRs) your Pickles open. It has no disconnect button; signing out is `gh`'s business.

- **Set up GitHub** appears when this Mac has no `gh`. It downloads GitHub's official build (about 14 MB), checks it, and keeps it for Picky. A `gh` you installed yourself (Homebrew or on your `PATH`) is found and used first.
- **Sign in to GitHub** opens a one-time code. Press **Copy code and open GitHub**, enter the code in your browser, and approve. The card connects by itself once you approve; you don't need a terminal. The code expires after 5 minutes. If the account needs more repository access, the card shows **Add permission**, which asks for one more browser approval.
- **Watch PRs** is the master switch (on by default). While it is on, Picky watches the PR open for the branch in each Pickle's work folder and shows new reviews and CI failures on that Pickle's card. Turning the switch off stops new-activity alerts and hand-offs. The PR badge still shows its reviews and CI. Auto-managed Pickles ([8.2](#82-context-line)) also receive merge conflicts, once per changed PR head, so they can resolve them under the chosen response style.
- **Response style** sits under the switch while it is on. It lists the instructions a Pickle can be given along with new activity; Picky adds the PR details (what came in, the counts, the link) in front, and you write only how the Pickle should respond. **Ask first**, **Act on its own**, and **Act and merge** are built in (**Act and merge** lets the Pickle merge with the repository's default method once the PR has an approval, every CI check passed, no review still requests changes, and GitHub says it can merge), and you can edit them (**Reset to default** brings back the text Picky ships) but not delete them. **Add response style** creates your own. Press a row to edit its name and instruction; the preview shows the message the Pickle receives, with an example PR's details; Picky writes those details in the language the app shows, and the preview is that exact text. Check **Use as the default response style** to make one the default. Closing the editor with unsaved changes asks once whether to discard them. The instruction is the only boundary: nothing else stops a Pickle from merging or closing a PR, so say so in the text if you want it. Review text is never included; the Pickle reads it with `gh`.
- If Picky is close to GitHub's request limit, the card says checks are slower or stopped and when they resume. If the signed-in `gh` account changes, the card says so. When Picky cannot read the connection state the card offers **Check again**, and a `gh` you installed yourself that is too old is named so you can update it.

#### MCP servers

The **MCP servers** section below the services connects [Model Context Protocol](https://modelcontextprotocol.io) servers through Pi's built-in MCP support. Servers are stored in Pi's global `mcp.json` (`~/.pi/agent/mcp.json` by default), so a server added in Hub is also available to Pi terminals, and servers added with `pi mcp add` appear in Hub.

- **Add server** opens on **Ask Picky**: describe what to connect ("Connect Sentry", a setup-guide link, or a README) and the main agent drafts the entry from the official docs. You review it before anything is saved, type any token into Picky's own field (it is written to `mcp.json` and never sent to the conversation), and Picky connects to check it. If the connection fails, Picky puts the old entry back and asks the agent once to fix the draft. While the agent drafts, a line at the top of the list offers **Open Conversation** and **Stop Waiting**. A draft you closed stays at the top of the list under **Proposals from Picky** until you review or discard it; drafts are kept in memory and a Picky restart drops them. If the agent's one fix fails too, the review offers to open the entry as JSON to fix by hand.
- **Enter JSON** in the same dialog accepts one server entry (`{"command": ..., "args": [...]}` for stdio or `{"url": ...}` for streamable HTTP) plus a name, or a whole `mcpServers` block pasted from Claude Desktop, Cursor, or VS Code.
- **Edit…** on a server opens its entry as a form (command, arguments, and environment variables for stdio; URL and headers for HTTP) or as JSON. Values that look like secrets (tokens, keys, Authorization) stay hidden; leave them empty to keep the saved value. You can also describe the change for Picky, which drafts it for the same review.
- **Available to** chooses which agents connect: **Main agent and Pickles** (default) or **Main agent only**. Tasks the main agent runs count as the main agent. Picky stores the second choice as `"pickyScope": "main"` in the server entry; Pi ignores this key.
- Each row shows the connection state and tool count. HTTP servers that use OAuth show **Sign in**, which opens the authorization page in the browser; Pi stores the tokens in `~/.pi/agent/mcp-auth.json`.
- Each row's switch turns a server on or off, and its **…** menu holds the tools list, the scope, sign-out, **Edit…**, and **Remove…**. These edit the shared `mcp.json`, so they affect Pi terminals too. A connection error is shown in plain words with the original message behind **Details**.
- If `mcp.json` cannot be read, the section says near which character the problem is and offers **Open File**. Fix the JSON and the list comes back on its own.

You can also ask the main agent to install a server in the conversation: show it the server's docs or settings page and say "install this MCP". A server without credentials it usually adds with `picky mcp-add` and checks with `picky mcp-list`; one that needs a token, or a change to an existing server, it drafts for review in Hub.

Adding, removing, enabling, or changing a server's scope applies to live sessions through the same automatic reload, whether the change came from Hub, the main agent, `pi mcp add`, or an edit to `mcp.json`. The server list updates on its own, and the new tools reach a busy session after its current turn. MCP tools are reached through Pi's `codemode` tool by default; a server's `exposure` setting in `mcp.json` changes that. Every Pickle starts its own connections to the stdio servers in its scope.

### 2.6 Memory

The **Memory** page lists the memories Picky and Pickles keep using across conversations, and holds the automatic memory cleanup card. Memory is part of Picky and needs no plugin. Memories stay in `~/.pi/memory` on this Mac, in the same files as the Memory Layer plugin, so memories it saved and ones a Pi CLI saves are all listed.

Each conversation starts with the titles of the memories it can use (up to 199, Core first) and reads a memory in full only when it needs it.

#### Saved memories

Search titles and content, and filter by scope (shared across projects or one project) and importance (**Core**, **Log**, **Note**; Core is used first). Add, edit, or delete a memory from the list. The editor's **Topic** field files a memory under a topic, shown on its row in the list; an empty topic becomes `general`. Deleting asks for confirmation and cannot be undone. Memories saved for a single conversation stay in that conversation and are not listed.

A memory's details show when it was saved and how often a conversation has read it, or, if none has, since when it has gone unread. For a memory saved before save dates were recorded, the date reads as "or earlier".

Picky records which memories each conversation was shown and which it read. Automatic memory cleanup uses that record to recommend deleting memories nobody reads; see below. Reading a memory with the `picky` command does not count, so one that only outside agents or scripts read can still be recommended for deletion.

Other agents and scripts can read, edit, and delete these memories with `picky memory-*` in the terminal ([13.10](#1310-picky-shell-command)).

#### Automatic memory cleanup

The card at the top of the page. It is on unless you turn it off.

- **When it runs**: Picky reviews memories after conversations are compacted, and 6 hours after you archive a Pickle (only Pickles archived while cleanup is on). Once something is waiting, Picky has been quiet for 30 minutes with no Pickle running, and 6 hours have passed since the last cleanup, it rereads the newest summaries (up to 10 compactions and 10 archived Pickles) with the memories they concern. If that moment never comes, cleanup still starts once 24 hours have passed since the last one ended, even while Pickles work, so it runs at least once a day whenever something is waiting and Picky is open or running in the background. It also stops waiting for a quiet moment when one of the two queues is full (10), since the next summary would push out the oldest. While suggestions wait for review, or after 3 failed runs in a row, only that daily start applies; suggestions from it are added to the ones already waiting, and the newer one stays when both change the same memory. **Clean up now** runs it immediately, except while suggestions wait, and **Stop** ends a run in progress. The ⓘ button beside the title explains when cleanup runs and what it sends.
- **Schedule and history**: the card says when the next cleanup starts at the latest, what it is waiting for, and how many conversations were left out since the last one because too many were waiting. **View history** lists the last 30 cleanups: when each ended, why it started, what it checked, what came of it, and how many conversations were left out before it. If a cleanup adds suggestions while **Review** is open, the ones you see stay as they are and the new ones wait; **Show them too** adds them to the list.
- **What it reads**: a Pickle's summaries are checked against its project's memories and the shared ones, the main conversation's against the shared ones only. An archived Pickle is not compacted: Picky summarizes the part no earlier compaction or archive covered, whether or not the VCC Compaction plugin is installed; a part too short to compact waits for the conversation to continue. Before proposing a new memory, cleanup may search and read Markdown and plain-text documents in your Pi folder and the project's repository, so notes you already keep in files are not duplicated.
- **What it changes**: it masks secrets and merges exact duplicates without review; secrets are also masked before anything is sent to the model. Other changes (merges, rewrites, deletions, scope moves, new memories) are left as suggestions. Cleanup is also told which memories went unread: ones whose title conversations kept seeing but none read in full, for 30 days (**Note**), 60 (**Log**), or 90 (**Core**), across at least 5 conversations. Time before Picky started counting is not included. It reads each one and recommends deleting those that are also finished or one-off; a preference or rule you would still want is left alone, because a title can be the whole rule and be followed without being read. The suggestion shows the measured days and conversations under the reason. Nothing is deleted without your review, and a recommendation you do not apply counts as a decision to keep that memory until it goes unread that long again. **Review** lists each suggestion with its before and after: **Apply N selected** applies the ones you select and drops the rest you were shown, **Discard suggestions** drops all of those, and **Later** keeps them for another time. **What changed** lists what the last cleanup applied.
- **Correcting it**: when a suggestion is wrong, open it in **Review**. **Give feedback** saves what you write as a cleanup rule: every later cleanup reads your rules as instructions, and a rule applies to all memories, not only the one it was written about. Giving feedback unchecks that suggestion; check it again if you still want it. The lock button under a suggestion (**Turn on “Don't move”**, “Don't rewrite”, or “Don't delete”, matching the suggestion) locks that memory instead: Picky itself drops such suggestions from then on, so a lock always holds, while a rule depends on the model reading it right. A locked suggestion cannot be applied until you **Unlock** it. The **Cleanup rules** row on the card shows how many rules and locked memories you have and how many suggestions locks ruled out in the last cleanup; **View rules** lists your rules, where you can add, edit, and delete them (up to 50, 500 characters each). The three **Cleanup locks** are switches in a memory's detail, and the list shows them beside the topic. Locks only hold back memory cleanup: you and your agents can still change or delete the memory, and secrets are still masked.
- **Undo**: memories are backed up before each change, and **Undo** restores the latest cleanup, except memories you edited since.
- **What is sent**: conversation summaries, memories, and instruction files such as `AGENTS.md` go to the **Automatic memory cleanup** model in **Settings → Accounts and agents → Models**, which uses model quota.

### 2.7 Settings

Settings keeps its category jump links visible while you scroll through seven groups: **General**, **Accounts and agents**, **Voice and input**, **Screen and overlays**, **Pickles and workspace**, **Notifications, permissions, and privacy**, and **Advanced and diagnostics**. Each group is a set of cards with the label on the left and the control on the right; [13](#13-settings-reference) lists every card. Most toggles and menus save immediately. Directory and provider text fields retain their own drafts and show **Save changes** / **Saved** status.

The **Accounts and agents** group starts with **Connected accounts**, the sign-ins for **ChatGPT / OpenAI Codex**, **Anthropic / Claude**, and **Google AI Ultra**. Picky keeps them in its own file on this Mac, apart from a Pi CLI you may also use, so signing in or out here does not change the Pi CLI and the other way around. The first time Picky runs with its own file it takes over the sign-ins the Pi CLI already had; if both keep using the same account afterwards, one of them may ask you to sign in again once.

Use **Sign in** to authenticate in your browser. ChatGPT also offers **Sign in with code**: copy the displayed code, open the sign-in page, and enter it there. Picky waits for approval and connects the account automatically; **Cancel** stops the attempt and clears the code. Claude uses browser sign-in only. **Refresh status** queries the current status.

**Google AI Ultra** connects a Google account on the Google AI Ultra plan and gives Gemini 4 Hydrogen, Neon, Carbon, and Gemini 3.5 Flash-Lite in every model menu. The Google AI Pro plan is not supported: an account without the Ultra plan connects, but its requests fail with a message saying so. The row shows three notes. Requests on the plan follow Google's Unpaid Services terms, so Google may log and review prompts and responses (**View terms** opens them). Google ends the sign-in after 7 days; requests then fail with a message that says so, with a **Sign in again** button that renews it from there ([8.3](#83-composer-behavior)). Picky cannot tell when the sign-in ended, so each Google AI Ultra account keeps its **Sign in again** button. All four models share the plan's monthly allowance, and Google does not report how much is left, so the plan has no limits card; when it runs out, requests fail with a message that says when it resets. Setup does not offer this account; connect it here.

A provider can hold several accounts. **Add account** (and **Add with code** for ChatGPT) signs in to another one; the browser connects whichever account it is signed in to, so switch accounts there first. Signing in to an account that is already listed refreshes it instead of listing it twice. Each account shows its plan and what is left of its session and weekly limits. Picky uses one account per provider everywhere: the main agent, every Pickle, Tasks, subagents, and scheduled jobs. Click another account to switch to it. Nothing restarts; conversations in progress use the new account from their next request. The account menu (**...**) has **Rename** (a name shown only in Picky), **Sign in again**, and **Disconnect**. Disconnecting the account in use hands over to the next one in the list. An account whose sign-in expired says so and offers **Sign in again**; it cannot be chosen until then.

### 2.8 Sidebar controls

The controls at the bottom of the sidebar are always available:

- **Check for updates**: runs the same action as the button in **Settings → General → New version**. Once Picky knows of a newer version the button reads **Install Update**, and after the download **Update and Restart**; Picky asks before restarting when a download finishes. Hidden in builds without automatic updates (Alpha), and dimmed while a check or download is in progress. The button also reports its own check: **Checking…** with a spinner, then **Up to date** for a few seconds, or **Check failed · Try again** (pressing it checks again). A failed download or install reads **Update failed · Try again**.
- **Show Dock** / **Hide Dock**: with one connected display, toggles that display's HUD dock. With multiple displays the control reads **Dock Display Control** and opens a picker with a visibility checkbox for every connected display. Each choice persists independently; opening a Pickle from a notification restores the required dock.
- **Send feedback (bug glyph)**: opens a feedback dialog from any Hub page. It supports **Bug report**, **Suggestion**, or **Other**; text; up to 5 attachments (100 MB each, 250 MB total); and optional masked diagnostics. **Send** saves the feedback and copies of its attachments on this Mac, then closes the dialog; Picky collects diagnostics and sends it in the background, and resumes queued feedback after a restart. The dialog's **Sent feedback** tab lists waiting and sent feedback together, newest first; click an entry to read and copy its full text. Feedback that fails, or whose delivery Slack did not confirm, has **Retry** or **Send again** and **Discard** there, and the **Write** tab says how many need attention. **Send again** may post the same feedback twice. For sent feedback Picky keeps the text, category, date, app version, attachment names, and whether the form or `picky feedback` sent it, on this Mac only; attached files and diagnostics are not kept. The newest 200 records stay, and **Delete record** removes one from this Mac without withdrawing the feedback. Feedback sent before Picky had this tab cannot be shown, because its text was not kept. `picky feedback` sends the same report from a terminal (see [13.10](#1310-picky-shell-command)). If feedback is unavailable in the build/environment, sending is disabled.
- **Quit**: asks for confirmation before terminating Picky. When saved settings require a fresh process, this becomes **Restart**. While **Keep running after quitting** is in effect, the confirmation offers **Quit Picky** (Pickles and scheduled jobs keep running in the background) and **Quit and Stop Background Work**; the menu bar icon's menu offers the same two. When saved settings need a restart, **Restart** joins them; it stops the background work first so it starts again with the new settings.
- **Light/Dark icons**: select and persist the appearance of every Picky window, the dock and cards included.

The installed Picky version and build number appear below these controls.

### 2.9 Inbox

The Inbox (수신함) is where follow-ups you asked for and updates from your scheduled jobs come in, without you having to ask at that moment. You can also ask Picky or a Pickle to put a result there, such as a write-up to read later. Ask "tell me the follow-ups after next Tuesday's release" or "remind me about this next week", and the agent writes down what to do while it still has the context, then sets when the item arrives, up to 90 days ahead. At that time the item arrives on Picky's own clock, even if the Pickle that wrote it is asleep; if Picky is not running then, it arrives when Picky starts and shows when it was due. Picky does not watch for conditions on its own: a scheduled job checks something each time it runs, such as whether the nightly build failed, and sends an item only when it finds that, and a script does the same with `picky inbox-add`. Ask Picky to set up such a job. When an agent finishes with work that has to wait, it may offer once to schedule an item; it only adds one if you agree.

An inbox item is not an alarm. An alarm rings one short line at a time and goes away when you dismiss it ([7.6 Alarms](#76-alarms)); an inbox item keeps what to do, why, and any files until you mark it handled. Say "alarm" or "inbox" and Picky uses that one. Otherwise a time with a short line ("tell me in 10 minutes") becomes an alarm, and a request with something to write down becomes an inbox item.

The page has three tabs:

- **Scheduled**: items that have not arrived yet, soonest first. Open one to read it early, **Receive now** to bring it in, or **Change time** to move it.
- **Remaining** (selected when the page opens): arrived items you have not marked handled. New ones have a blue dot. Opening an item does not finish it; choose **Handled** when you are done, or **Remind me again** to send it back to the schedule, for example when a release slipped.
- **Handled**: kept until you delete them. **Back to remaining** returns one.

You can also act on items from the list without opening each one. Point at a row and its time gives way to a check (**Handled**, or **Back to remaining** on the Handled tab) and a trash button. Right-click a row for the same actions plus **Remind me again** (**Change time** on Scheduled) with **Tomorrow, same time**, **In 3 days**, or **In a week**, and **Copy link**. After you click a row, the list takes the keyboard: `E` marks the open item handled, `Delete` deletes it, and the arrow keys move up and down. Marking a **Scheduled** item handled brings it in handled at once, so it does not arrive later. When the open item leaves its tab this way, the item below it opens.

Items on the same subject, such as a weekly report or a follow-up and its correction, stay separate items in their own tabs and are never changed after they arrive. When an item has others on its topic, **N on this topic** beside its title lists them all, wherever each one is; pick one to open it, or choose **Show latest** to jump to the newest one that arrived.

An item that came from a Pickle, a scheduled job, a conversation, or a meeting has a button that opens it (**Open Pickle**, **Open scheduled job**, **Open conversation**, **Show in conversation** for a Task's item, **Open meeting**). Below an arrived item, type in **Continue with …** to answer whoever left it: the Pickle that wrote it if it is still in the dock, otherwise (archived or deleted) Picky. The agent reads the item itself, so you can just write "the release is out, go ahead". The link button copies a `picky://inbox/…` link; paste it into any conversation and the agent reads that item. Items still in **Scheduled** have neither the field nor the link button until they arrive. Delete shows **Undo** for a few seconds.

The menu bar icon and the **Inbox** row in the sidebar show how many new items arrived. Briefings before meetings arrive here ([2.10](#210-meetings)), but meeting notes do not: a meeting whose notes you have not opened gets a dot in the Meetings list and counts on the **Meetings** row and in the menu bar icon's number until you open it on its card or the Meetings page. **Arrival notices** at the top of the page turns the short notice in the dock on or off; the counts stay either way. Attachments are copies kept by Picky, so they stay even if the original file moves. Items stay until you delete them; when the inbox nears its limit (8,000 items or 2 GB of attachments) the page suggests deleting handled ones, and once it is full new items are refused.

Scripts and scheduled jobs can add items too: `picky inbox-add "Weekly report" --at "2026-11-10 09:00" --body-file report.md`. See `picky inbox-add --help` for the options.

### 2.10 Meetings

Picky can record a meeting on your Mac, transcribe it, and write notes with the decisions and action items, which you can hand to a Pickle. No bot joins the call: Picky records the sound your Mac plays (the other side) and your microphone as two tracks. A recording you made elsewhere, such as a voice memo of an in-person meeting, becomes the same kind of meeting when you import it. The **Meetings** page, below **Inbox** in the sidebar, keeps them all.

Past meetings are grouped by today, yesterday, this week, last week, then month. Older rows show the date instead of the time.

#### Before a meeting

With Google Calendar connected in **Integrations**, Picky reads the next day and a half of your calendar every 15 minutes and turns events with other guests or a call link into upcoming meetings. All-day events, cancelled events, and events you declined are left out. Other events can be made meetings from the Hub calendar with **Make It a Meeting**. Meeting features only read your calendar; they never create or change events.

Before an upcoming meeting with attendees, Picky can write a briefing for the inbox: earlier meetings with the same people or title and their open action items. By default it asks first. At the **Briefing time** (10 minutes before the start by default) the meeting appears at the top of the dock with **Prepare a briefing?**, and **Prepare Briefing** writes it and puts it in the inbox as soon as it is ready; the meeting card has the same button, the meeting on the Meetings page has **Prepare Now**, and each offers **Try Again** after a failure. Turn on **Auto briefing** (above the upcoming meetings on the Meetings page, or in the Meeting helpers settings) and Picky writes every briefing on its own, arriving 10 minutes before the start by default. Give a briefing more to work from on the Meetings page before the meeting starts: write notes or an agenda in its **Context** or **Memo**, and put the documents it should read into its **Materials** (a link written in the Memo or Context goes there by itself). Picky then gathers before it writes, starting about 30 minutes before the briefing arrives: it reads the materials, searches your earlier meetings and memory, and names its sources. What it could not read is listed on the briefing's last line. If you change the Context, Memo, or Materials after the briefing was written, Picky writes it again about a minute later. To change one briefing, tell Picky ("also read this thread for the 3 pm briefing", "make it shorter"). With Auto briefing the meeting appears at the top of the dock when the briefing arrives (**Starts in 10 min · Briefing ready**), and from 10 minutes before the start its row offers **Record**, with **Briefing** and **Don't Record** beside it. Click the row's icon to open the meeting card, which shows the start time, attendees, and the first lines of the briefing.

A recurring event you don't want briefed, such as a weekly release, can leave meetings for good. Click **Stop Making It a Meeting** under its briefing in the inbox or in its calendar details, or choose **This recurring event from now on** when you delete its upcoming meeting. Picky then removes the upcoming meetings it already planned for it, with their briefings, and plans no meeting and sends no briefing for later occurrences; the event stays in the calendar. To change it back, click the event in the Hub calendar and choose **Make Every One a Meeting**, or **Just This One** for a single occurrence. If you later change "this and following events" in Google Calendar, Google treats them as a new recurring event and Picky plans meetings for it again.

Turn on **Record when it starts** for a meeting (on the meeting card, the Meetings page, the calendar, or the briefing) and Picky starts recording at the start time without asking. Picky must be open at that time.

When a call app starts using the microphone, the dock asks **On a call · Record it?** with **Don't Record** and **Record**. A detected call is never recorded without your answer; turn the question off with **Detect calls**.

#### Recording

Start recording from any of these:

- The dock's **New** (`+`) popover → **Record Meeting**, which records right away.
- **Record** on an upcoming meeting or call row in the dock.
- **Start recording** on the Meetings page or in the Hub calendar, from 10 minutes before an event starts until it ends.

While recording, macOS shows its screen-recording indicator in the menu bar. Picky's own spoken replies and sounds are left out of the recording. The dock row shows the elapsed time and the last words heard. It says **Transcription stalled** when sound comes in but the live transcript has stopped, and **No sound detected** when neither track hears anything; recording continues in both cases.

Click the row to open the meeting card: the live transcript (macOS 26 or later; on earlier versions the transcript appears after the meeting), action candidates Picky spots in the conversation, **Pause** and **Resume**, **End Recording**, and a box for memos. A memo is saved with the time it was written, and the notes take it into account.

Only one meeting records at a time. When the next meeting on your calendar starts while you are recording, the dock row says **Next meeting starting** and offers **Keep Recording** and **Record Next Meeting**; the second ends the current recording, starts its notes, and records the new meeting. If you do nothing, the current recording continues. Picky switches without asking only when both meetings have **Record when it starts** on; a recording you started yourself is never ended for you.

#### After the meeting

When you end the recording, the card shows each step: the recording is saved, transcribed, then summarized into action items. You can close the card; the work continues. With Groq as the transcriber, transcription that takes longer than 30 seconds offers **Don't Wait**, which transcribes on this Mac instead. Picky keeps part of each hour's Groq limit for dictation, so a long recording may wait for the limit; the card then says when it continues and offers **Don't Wait** right away. Transcription runs in the app: if you quit Picky before it finishes, the meeting reads **Open Picky to transcribe** and continues the next time Picky opens. A recording that stopped partway keeps the audio up to that point.

When the notes are ready, the dock row reads **N to do · Ready** (**Ready** when there are none), or macOS shows a notification if no dock is visible. Until you open them on the card or the Meetings page, the meeting has a dot in the list and counts on the **Meetings** row and in the menu bar icon's number. If a step fails, the row says **Couldn't finish**; click it to open the meeting, where the banner says which step failed and offers **Write Notes Again** or **Transcribe Again**.

#### Notes and action items

The **Notes** tab has the summary, the decisions, and the action items. Each action item carries the quote and time it came from. Its tag says who said they would do it: **Me** for you, or the other person's name (**Someone else** when the notes could not tell who). An item with no tag has no certain owner. Click the circle to mark an item done or not done. To drop an item that is not something to do, point at it and click the **x** at its right edge, or right-click it and choose **Delete Action**: it leaves the list for good, and writing the notes again does not bring it back. An item a Pickle is working on cannot be deleted until the Pickle finishes.

**Hand to a Pickle…** beside the action items opens a confirmation. Check the items to hand off (every open item is listed, and all but other people's are checked to begin with; a Pickle given someone else's item helps you follow it up) and pick a folder from the same popover as the dock's **New**. The checked items go to one Pickle, along with the meeting summary and a minute of conversation around each item's quote. The Pickle is told to leave any email as a Gmail draft and not to send it. The item then shows **In Progress** or **Done** with a link to the Pickle. When a hand-off fails, the item says why, for example **Folder not found**, and offers **Hand off again**. `picky meeting-handoff` can also start one Pickle per item.

Below the notes, **Ask about this meeting** sends a question ("who brought up the discount?") to the main agent, which reads the meeting before answering. The finished meeting's card has the same box.

**Context · Memo · Materials** holds what the transcript and the notes should know (names, roles, product and company names), the memo, and the meeting's materials. After you change one of them, Picky offers to write the notes again.

**Materials** are the documents a meeting draws on: the briefing before it and the notes after it both read them. A link you write in the meeting's **Memo** or **Context** becomes a material by itself, and you can add a link or a text directly with **Add**. Picky opens a link with the tools you have connected (the Notion connection, the Google connection for Docs and Sheets, a skill or MCP server of yours for Slack, GitHub, Jira, a plain web page, and so on), which takes a few minutes, and keeps only a short summary of it on this Mac, never the document. Open a material to read what Picky kept, **Open Original**, or **Read Again** after the document changed. When a link could not be read, its row says why (no tool for that kind of link, a sign-in or permission is missing, nothing is there, it took too long); **Paste Content** lets you put the text in yourself. A link that lives in the Memo or Context leaves the materials when you delete it there; the others have **Remove**. Documents the briefing found on its own are kept as materials too, marked **Found by the briefing**. A meeting keeps up to 20 materials, and a text you write up to 8,000 characters. The notes use a material only for what was actually discussed, and name it in parentheses where they lean on it.

#### Transcript

The **Transcript** tab lists each line with its time and speaker. In a recorded meeting, **Me** is your microphone and **Them** the other side; when several voices share a track, Picky tells them apart on this Mac as **Speaker 1**, **Speaker 2**, and so on (the model, about 11 MB, downloads the first time it is needed). Click a speaker to say who it is; when you leave the tab, Picky writes the notes again with the names, and **Write Notes Again** under the lines does it without leaving. Handed-off and finished action items stay. Notes written again do not mark the meeting as unread.

Search the whole transcript, play the recording from any line, and copy a link to one moment (`picky://meeting/<id>?t=mm:ss`); paste it into any conversation and the agent reads the meeting from there. Lines that may not be accurate are hidden until you turn on **Show unclear lines** next to the search field. **More** (`…`) can write the notes again or transcribe again with another transcriber; earlier transcripts are kept, and you can switch which one is shown.

The search field above the list searches what was said in every meeting.

#### Info, import, and deleting

Click a meeting's title to rename it, or right-click its row in the list and choose **Rename**. **Copy link** beside the tabs copies `picky://meeting/<id>` for the whole meeting.

The **Info** tab shows the time, the attendees, the location, the speaker count, the transcriber, the file size, and the linked calendar event. **Link calendar event** picks the Google Calendar event a recording belongs to and brings in its title, attendees, and location; the meeting keeps its own time, and when the two differ Picky offers **Use the event's time**. **Change event** and **Unlink** undo or replace the link. Changing the attendees or the location here does not change your calendar. A meeting without a linked event has no location until you add one (`picky meeting-edit <id> --location "<place>"` does the same).

**Speakers** on the **Info** tab is how many voices Picky separates in the recording. It starts from the attendee list when that names 2 to 10 people, you included, and is **Automatic** otherwise, which lets Picky count the voices itself. **Edit** sets a number from 1 to 20 or **Automatic**. The count applies only when the meeting is transcribed: if it already has a transcript, Picky asks whether to transcribe again now, with the transcriber shown and a **Change** link to pick another. Transcribing again rewrites the notes and starts without speaker names. A text transcript, or a meeting whose recording file was deleted, has no **Speakers** row. `picky meeting-edit <id> --speakers <n|auto>` sets the same count.

**Import File**, or dropping a file on the page, imports an audio or video file, or a transcript as text (txt, md, srt, vtt). Picky keeps a copy and leaves the original alone, suggests the calendar event that overlaps the recording time, and lets you pick the transcriber. A text transcript is summarized without transcribing. An imported recording is one track, so it has no Me or Them. Importing the same file again opens the existing meeting. If a downloaded file's date is not when it was recorded, fix it with **Time → Edit**.

Recordings stay until you delete them, so a meeting can be transcribed again later. **Delete Recording File** removes the audio and keeps the transcript, notes, and action items; **Delete meeting** removes everything. Neither can be undone, and a meeting that is recording can't be deleted.

#### Meeting with Picky

A **Meeting with Picky** is a spoken one-on-one conversation with Picky about one agenda: to test a hypothesis against someone, think a problem through out loud, or practice an interview or a pitch. Picky can talk as a persona you pick. The conversation is kept like any other meeting, with a transcript, a recording of both voices, and notes.

Click **Meeting with Picky** at the top of the Meetings page. The sheet asks:

- **What do you want to talk about?** The agenda, which becomes the meeting's title.
- **Persona**: who Picky talks as. The first chip, **Picky**, talks as itself. Six personas are there to start with (a thinking partner, a devil's advocate, a Socratic questioner, an interviewer, an investor, and a demanding customer); they are yours to edit or delete, and a deleted one doesn't come back. **+ Write your own** describes a persona for this meeting only, and **Save for next time** keeps it. **Manage** opens the list, where each persona has a name, a description of its character and what it presses on, **Who speaks first** (the persona opens with a question, or you do), and **Feedback afterward**.
- **What it should know**: background, what is decided so far, links to read. The conversation knows the agenda, what you write here, the meeting's memo and materials, and related memories; it can't look anything else up while you talk. A link becomes one of the meeting's materials.
- **How you talk**: **Push to Talk** (hold the voice shortcut while you speak) or **Hands-free** (just speak; Picky answers when you stop for a moment, and you can cut in while it is speaking). Hands-free needs macOS 26 or later.

**Start Conversation** puts a row in the dock and selects the meeting on the Meetings page; click the row, or **Open Meeting Card** on the page, to open the meeting card. The card shows the conversation as it goes and what Picky is doing (**Listening**, **Thinking**, or the persona speaking), and you can **Type instead of speaking**. **Pause** and **End Conversation** are on the card and on the dock row, and **Continue Conversation** picks a paused one up again. While a Push to Talk conversation runs, the voice shortcut talks to the meeting; pause it and the shortcut goes back to Picky. In a Hands-free conversation the shortcut stays with Picky, and the meeting stops listening while you hold it. A hands-free conversation pauses itself after 5 minutes in which nobody speaks. Only one meeting runs at a time, so a conversation can't start while a meeting records.

The persona's voice is the one set under spoken replies ([13.6](#136-voice-stt--tts-voice-and-input)); with spoken replies off, the system voice speaks. Push to Talk uses your voice input transcriber, and Hands-free transcribes on this Mac.

After **End Conversation**, Picky writes the notes: a summary, the decisions, and the things you said you will do. The notes carry **Feedback** only when the persona's **Feedback afterward** says what to look at (the devil's advocate and the interviewer do to start with); leave it empty for no feedback. **Continue Conversation** on a finished meeting opens it again where it ended, and ending it again rewrites the notes. A conversation in which you said nothing has no notes.

From a conversation with Picky, ask it to start one ("talk this pricing idea through with me as a skeptical CFO"): Picky starts it and is told to write what matters from your conversation into the meeting's context. From a terminal or a Pickle, `picky meeting-virtual-start "<agenda>" --context "<text>"` does the same; `--persona`, `--persona-prompt`, `--material`, and `--mode handsfree` set the rest, and `picky meeting-virtual-start --help` lists them. A request from the phone cannot start one.

#### Settings and privacy

These settings are in two cards in **Hub → Settings → Voice and input**: **Meeting transcription** (the Transcriber row), which **Meeting Settings** at the top of the Meetings page opens, and **Meeting helpers** (the other rows), which **Meeting Helpers** opens:

| Setting | Values / behavior |
| --- | --- |
| Transcriber | **Apple** (default) transcribes on this Mac. **Groq · Fast** and **Groq · Accurate** send the recording to Groq and need the Groq key from Speech recognition ([13.6](#136-voice-stt--tts-voice-and-input)). The live transcript while recording always uses Apple. |
| Import meetings from calendar | On by default. Makes upcoming meetings from your connected Google Calendar's events with other guests or a call link. |
| Briefing before meetings | On by default. Puts earlier meetings and open action items in the inbox before a meeting with attendees, and reads the meeting's Context, Memo, and Materials. The next three rows show only while this is on. |
| Auto briefing | Off by default: the dock asks before each briefing. On: Picky writes every briefing on its own. The same setting as the switch above the upcoming meetings on the Meetings page. |
| Briefing time | 5, 10 (default), 15, 30, or 60 minutes before. With Auto briefing, when the briefing arrives; otherwise when the dock offers to prepare it. The upcoming meeting appears in the dock at the same time. |
| Briefing instructions | Empty by default. Where every briefing should look or how it should read, in your own words ("for the weekly sync, skim the last week of #growth"). With any text, Picky gathers before every briefing, which takes a few minutes per meeting and uses the Fast Task model. |
| Detect calls | On by default. Asks whether to record when a call app starts using the microphone. |
| Find action candidates during meetings | On by default. Shows promises from the conversation on the meeting card while recording. |

The notes are written with the **Meeting notes** model, and a persona answers with the **Meeting with Picky** model ([13.3](#133-main-agent-and-models-accounts-and-agents)); what you say in a Meeting with Picky goes to that model's provider as text. Recordings, transcripts, and notes are stored on this Mac under `~/Library/Application Support/Picky/Host/`; a recorded meeting's audio leaves the Mac only when you choose Groq, and the transcript goes to the model provider that writes the notes. In a Meeting with Picky, Push to Talk sends your voice wherever Speech recognition sends it, and while spoken replies are on, the persona's words go to the Spoken replies provider.

The phone page has no meeting screen, and a request from the phone cannot start a recording on the Mac.

Everything on this page can also be done with `picky meeting-*` commands, so Picky and Pickles can handle requests like "link the meeting I just had to the partner call event". Run `picky --help` for the list.

### 2.11 Vault

Open **Vault** (인증 정보) in Hub to keep web logins and API tokens for Picky and Pickles. Passwords, tokens, and one-time-code setup keys stay in this Mac's Keychain; item names, settings, and use records stay on this Mac. Picky must be running to use them. Add values here rather than pasting them into a conversation.

#### Add and use an item

- **API token**: give it a name and a value, choose the request header, and optionally restrict destination hosts, HTTP methods, and paths. Picky attaches it to HTTPS requests. Leaving the hosts empty permits requests to any host and use as an environment variable in a command. The command can read that value, so only allow commands you trust; output masking is not a sandbox and cannot catch every transformed value. By default Picky and Pickles are told to use such a token only for its own service. To register it with another service, ask in your own message and name the token and where it goes, for example “register my Notion token as the secret `NOTION_TOKEN` of my Cloudflare Worker `my-worker`.” This is guidance to the agent, not a limit Picky enforces; to hold a token to certain addresses, enter its hosts.
- **Web login**: save the sites it is for, a username, and the password. Picky can fill them into a matching HTTPS page in Chrome, including subdomains, and submit the form when asked.
- **OTP**: add a time-based one-time code to a web login from a QR image or setup key, or hand setup to Picky. OTP use has its own approval setting. Registering a new QR code on a site can stop an existing authenticator's codes from working. Keep recovery codes and another way to sign in: losing this Mac also loses the key stored here. Removing the OTP in Picky does not turn off the site's two-step verification.

Each item has an optional **Purpose** (용도): a sentence or two on what it is for or when to use it, up to 200 characters. Picky and Pickles are shown the purposes at every turn, so they can pick the right item without you naming it. It is not a secret; never put the token or password in it. You can also tell Picky what an item is for and it will write the purpose for you.

Ask for the work and name the item, for example “use the reporting token to fetch this month's totals.” The main agent's Tasks and scheduled jobs that run while Picky is open can use API tokens for requests and commands, with questions shown in the main conversation and the Task's name (a scheduled job's id) in the use record. Tasks cannot fill web logins or register OTPs.

#### Choose what happens before use

Each item has an on/off switch, a choice of who may use it (the main agent, Pickles, or both), and **Before use**:

- **Notify, then use unless stopped** is the default for a manually added item, with a 5-second countdown (3 or 10 seconds are the other choices). Choose **Cancel use** on the notice card before time is up, or **Use now** to skip the wait.
- **Ask before use** waits for you to choose **Allow** or **Deny** in the conversation. You can set a timeout that denies the request if you do not answer. Before allowing, pick how long: **Just this time** (the default), **Keep allowing this Pickle** (a Pickle's request only; lasts until that Pickle is deleted or Picky restarts), or **Always allow (stop asking for this item)**, which changes the item's setting for everyone permitted to use it.
- **Use without asking** permits immediate use.

A scheduled job follows each item's own setting. An item set to **Ask before use** is asked in the main conversation and must be answered before the job's run time limit (10 minutes unless the job sets one), or the run stops.

Requests the main agent starts from outside text, and Tasks created or instructed by those requests, ask each time regardless of the item's setting. An item's details show its use history and let you revoke remembered allowances. These controls govern Picky's normal tool path; they do not isolate credentials from programs running as your Mac user. The local CLI can change use settings too.

**Bulk edit** changes the items left in the current tab and search, including items inside closed groups. Review the count before applying. Fields left at **Don't change** keep their values; OTP approval settings remain separate.

#### Import Chrome passwords

Import directly from a Chrome profile on this Mac, or from a password CSV exported by Chrome (another password manager's CSV works if it has url, username, and password columns). Review what will be added, updated, or skipped before applying. New logins come in off; the review sets who may use them and what happens before use once you turn one on. A login that is already in the Vault only gets the new password. Imported logins that remain off are folded into groups by source. Search finds them without opening each group, and a group's menu offers **Import again** and removing the logins in it that are still off.

Import is a copy, not a sync. Import again to pick up Chrome changes; this can also overwrite a password you changed in Picky. Removing a Vault item does not remove the Chrome password. HTTP sites and IP-address logins are skipped. A CSV contains readable passwords, so the review offers to move the file to the Trash after importing (on by default); empty the Trash too.

The CLI also provides `picky vault-list`, `picky vault-set`, `picky vault-remove`, and `picky vault-add` (which reads a new value from standard input). Run each with `--help` for its options. `picky vault-set <item> --note "<text>"` writes an item's purpose (`""` removes it), and `--host`, `--add-host`, `--remove-host`, or `--any-host` change where it may be used. Existing values and OTP setup are managed in Hub, not read back through the CLI.

## 3. Global shortcuts

Default shortcuts:

| Feature | Default | Behavior |
| --- | --- | --- |
| Push to Talk | Control + Option | Hold to speak; release to send. |
| Quick Input | Double-tap Control | Opens a text composer near the cursor. |
| Focus Pickle | Left Command + Right Command | Opens the first unread Pickle on the cursor's display and gives its HUD keyboard focus. If none is unread, opens the most recently opened Pickle, then the first active Pickle. |

Shortcuts are configurable in **Hub → Settings → Voice and input**.

Supported shortcut shapes:

- Push to Talk:
  - Modifier-only combo, such as `Control + Option`.
  - Modifier + key combo, such as `Control + Option + Space`.
- Quick Input and Focus Pickle:
  - Double-tap a single modifier, such as Control twice.
  - Modifier + key combo.
- Focus Pickle also supports the side-specific physical Left Command + Right Command chord used by default.

The shortcut editor prevents invalid or conflicting shortcuts. **Restore all defaults** → **Restore** puts all three back.

### 3.1 Pausing shortcuts

**Pause Shortcuts** stops Push to Talk, Quick Input, and Focus Pickle from reacting, for example while you play a game whose keys overlap with them. Your saved shortcuts are not changed.

- **Pause or resume**: right-click (or Control-click) the Picky menu bar icon and choose **Pause Shortcuts**; choose **Resume Shortcuts** to turn them back on. The **Pause Shortcuts** switch in **Hub → Settings → Voice and input → Shortcuts** does the same.
- **While paused**: the menu bar icon carries a pause mark, and its menu says **Shortcuts are paused** above **Resume Shortcuts**. The dock shows a **Paused** row at the top (an icon at the start of a horizontal dock); click it to resume. A shortcut pressed while paused does nothing and shows nothing. The pause lasts until you resume or Picky restarts.
- **What else changes**: the Escape double-tap that stops the main agent does not react while paused, so a game's Escape key cannot stop a reply; the **Stop** pill still works. If you pause while holding Push to Talk, that recording is sent when you release. Running work, meeting recordings, alarms, and notifications continue.

## 4. Push to Talk voice input

Basic flow:

1. Hold the Push to Talk shortcut.
2. Speak naturally.
3. Optionally draw on screen while holding the shortcut.
4. Release the shortcut.
5. Picky transcribes speech, captures context, and sends the request to Pi.
6. Replies appear in the Picky cursor bubble, **Hub → Conversation**, or the Pickle HUD depending on routing.
7. If TTS is enabled, Picky also reads replies aloud. While it reads, the cursor bubble shows a speaker mark beside Picky's name, keeps the sentence being spoken at full strength, and sets the rest back. The bubble shows at most eight lines; a longer reply scrolls with the voice so that sentence stays in view.

> **Clamshell mode:** Apple silicon and T2-equipped Mac laptops hardware-disconnect the built-in microphone when the lid closes ([Apple Platform Security](https://support.apple.com/guide/security/hardware-microphone-disconnect-secbbd20b00b/web)). Select an external microphone in **System Settings → Sound → Input** before using Push to Talk with the lid closed. If Azure STT receives only digital silence, Picky skips the network request and reports that no speech was detected.

### 4.1 Voice interruption

Starting a new voice input stops a spoken response and the main agent's reply in progress, so you can correct, redirect, or continue without waiting for it to finish. Tasks and work already handed to a Pickle keep running ([5.2](#52-tasks-and-pickle-choices)).

### 4.2 Dictating into a Pickle

Push to Talk goes to the main agent unless a Pickle is armed as the input target (see 4.3) or a Push to Talk **Meeting with Picky** is running ([2.10](#210-meetings)). Hovering over a Pickle card does not change the target.

To speak to one Pickle, use the microphone button on the left of that Pickle's composer toolbar:

1. Click the microphone, or press `Cmd + D` while the Pickle's composer has keyboard focus. The line above the composer shows **Listening** and the elapsed time.
2. Click it again or press `Cmd + D` again to stop. Picky transcribes the recording and adds the text to the end of the composer, after anything you already typed. Nothing is sent yet.
3. Review or edit the text, then send it as usual. While the Pickle is running, Return steers it and `Option + Return` queues a follow-up ([8.3](#83-composer-behavior)).

Press `esc` while listening to cancel without changing the composer. If nothing was recognized, the composer stays as it was and the status line says so. **Microphone access needed** on that line means Picky lacks microphone or speech recognition access; allow both in System Settings. Only one Pickle can dictate at a time, and Push to Talk is ignored while a composer is dictating.

### 4.3 Screen-context target to a Pickle

You can explicitly arm a Pickle as the target for the next Picky screen-context input:

1. Open a Pickle card.
2. Click the input-target badge at the left of the header, or press `Cmd + K`. To arm a Pickle without opening it, right-click it in the dock and choose **Send Next Input to This Pickle**.
3. The card closes. While the Pickle is armed, its composer shows: “The next voice or Quick Input message goes to this Pickle”.
4. To keep targeting the Pickle until you clear it, press and hold that badge for about one second, or right-click / Control-click it in the dock and choose **Pin Input to This Pickle**.
5. Use Push to Talk or Quick Input.
6. The next screen-context input is sent directly to that Pickle.
7. By default, the input is delivered **After current response**, so it waits for the Pickle's current turn to finish. Change **Hub → Settings → Voice and input → Sending to a working Pickle** to **During current work** if you want Push to Talk and Quick Input to steer the Pickle during its current turn instead.
8. A one-shot target clears after delivery. A pinned target stays armed until you click the badge again, choose **Unpin Input** from its dock context menu, or pin another Pickle.
9. If the request includes a screenshot, the Pickle can point at or draw on that screen to explain its answer. A text-only request does not enable screen drawings.
10. Drawings appear alongside the sentence they explain. With spoken replies on, they appear as the sentence starts playing; some voice services play the full reply at once. With spoken replies off, the text and drawings still appear progressively.
11. Clearing the one-shot input target does not cancel the reply. Drawings may stop or disappear if you send a newer screen request, cancel the reply, or the screen changes.

## 5. Quick Input text input

Quick Input opens a small text composer near the pointer, so you can type a request to Picky, or to the Pickle you chose as the input target, instead of speaking it. The default shortcut is double-tap Control; change it in **Hub → Settings → Voice and input**.

Behavior:

1. Trigger Quick Input.
2. A compact composer card appears near the cursor. Under the text field it shows the Pickle the message goes to (only when you chose one as the input target), a toggle that says whether the next request takes your screen with it (**Screen included**, **No screen**, or the number of screens; click it to change that), an **esc** key that closes the composer, and the send button. For main-agent input, recent main-session messages appear in a lightweight history card above it; scrolling the history makes the card solid until the next presentation. Picky's Tasks show there as one status line each. A question about handing work to a Pickle has the same **Hand to Pickle**, **Don't hand off**, and **Cancel request** buttons as in Conversation; when it belongs to your latest request, the card opens on it. An answered question stays as one line, with **Open Pickle** when it created one. Once you scroll the history, **New conversation** appears above the composer and starts a fresh main-agent conversation.
3. Type a message. A message too long for one line wraps, and the card grows upward to show up to five lines; a longer one scrolls. `Option + Return` starts a new line.
4. Press Return or click the up-arrow send button.
5. Press Escape or click the **esc** key to close.

Quick Input captures the current context just like voice input.

When a Pickle is armed for screen input, Quick Input names that Pickle in the placeholder and under the text field, hides main-agent history, and keeps that recipient fixed for the submission. If delivery fails, the draft, recipient, and any drawn ink are restored so you can add more marks and retry. A fresh Quick Input presentation uses the currently armed recipient and never silently reuses an earlier failed target.

After a successful handoff, the Pickle runs independently. The main-agent **Stop** pill, its Escape double-tap shortcut, and starting another Push to Talk input do not cancel that delivered work. Use **Stop** on the Pickle itself to cancel it. You can still cancel a Quick Input handoff while Picky is capturing or sending it. Pinning a Pickle keeps it selected for future inputs, not attached to the main agent's cancellation controls.

Quick Input is suppressed while Push to Talk or dictation is active, and also while you are mid-rebind in the shortcut editor, so the two input modes do not fight for focus or hijack capture.

### 5.1 Main-agent activity, questions, and cancellation

While the main agent is working, a small activity card near the cursor shows only readable progress, one line per step: the title of a shell command, memory lookups and saves, web search queries, **Using {server} MCP** for any MCP call, and the title of a Pickle it is starting or steering. Other steps name what they work in, at one level: an app or service (Google Chrome, GitHub, Xcode, your calendar, mail, or documents) or the kind of step (reading or editing files, reading a web page). A small mark leads each line: the installed app's icon, a brand mark, or a plain symbol. Commands, paths, URLs, and queries never show. Two steps in a row on the same target share one line, and a step that runs past ten seconds shows its elapsed time. Thinking shows as **Thinking…** without its content. Steps with no known target stay behind a single **Working** line. The phone's Picky room shows the same kind of line for the step running now ([15.3](#153-using-it-on-the-phone)). When the main agent asks you a question, a form headed **Question from** and its name opens in the center of the screen under the pointer; you can drag it aside. Multi-question requests advance one step at a time; radio and checkbox questions can offer a **Type your own** option, and text questions accept free-form input. **Skip** (or Escape) closes the form without an answer. Sending a new request by voice or text while the form is open also closes it, and Picky reads your request instead.

An active main turn also shows a pill at the top center of the screen under the pointer. Click **Stop** to abort the current turn, or press Escape twice within the confirmation window, as the **esc ×2** beside it says; after the first press the pill asks for one more. In the same pill, **Dismiss** closes the reply without stopping the turn: it stops the voice and removes the cursor bubble and drawings, a reply that arrives later is neither shown nor spoken, and the final answer still lands in the main conversation. After a click it briefly reads **Dismissed**, then only **Stop** remains for that turn. Escape twice still stops the turn. While Quick Input or a question form is open and focused, the pill is hidden and Escape goes to that panel instead. During Korean or other IME composition in the question form, Escape is first passed to the input method so it can cancel the marked text instead of dismissing the form.

### 5.2 Tasks and Pickle choices

Picky decides how to handle each request you send it:

- Translations, short checks, and other quick questions get an answer right away.
- Multi-step work, such as finding and editing files, researching several sources, or running a one-off script, runs as a **Task** in the background. Picky says it started and keeps talking with you meanwhile.
- Production code work (a product bug fix, a feature, a refactor, or building a product project) starts with a question: **Hand to Pickle** or **Don't hand off**. If you don't hand it off, Picky does it here as a Task. Nothing starts until you answer. If you close the question, it stays pending until you answer it in **Conversation** or cancel it.
- When you ask for a Pickle directly, such as "hand this to a Pickle", Picky creates one without asking.
- When you ask Picky to do something in another Mac app, it operates the app itself, even when that takes several steps, instead of starting a Task ([16](#16-operating-mac-apps)). When you ask how or where to do something, it guides you step by step ([6.2](#62-step-by-step-guides)).

A Task belongs to the main conversation. Its result arrives once Picky is not busy with your current request or a question, as a short summary beside the pointer that is read aloud when spoken replies are on, whether you asked by voice or by text; the result of a request from your phone is not announced on the Mac. Interrupting Picky's reply with Push to Talk or **Stop** does not stop Tasks. Stop a Task from its block or ask Picky to stop it; stopping does not undo files the Task already changed. Up to 4 Tasks run at once; more wait as **Queued**.

In **Conversation**, each Task is a block that keeps its place while its state changes; while it runs, it shows the elapsed time. Next to its title, the block shows the level Picky picked for it (**Fast**, **Balanced**, or **Powerful**), which decides its model; set the model for each level in **Task models** (see [13.3](#133-main-agent-and-models-accounts-and-agents)). **Details** shows the instructions, the result summary, files, the checks that actually ran (**No verification run** when none did), what is blocking it, the model and reasoning level it ran on, and the working folder. **Stop** ends a running Task and its background jobs; **Continue** resumes a stopped, failed, blocked, or interrupted Task in the same worker session. A waiting question offers **Cancel request**, **Don't hand off** (Picky does the work here), and **Hand to Pickle**; if creating the Pickle fails, **Retry** appears with the error. Once answered, the question stays as one line saying what you chose, with **Open Pickle** when it created one. Finished Tasks and answered questions leave the conversation with the messages around them; work still running and questions still waiting stay. A new session starts without earlier results.

If a Task finds that the work needs production code changes, it pauses and Picky asks the same question. **Hand to Pickle** passes the Task's findings and changed files to a new Pickle; **Don't hand off** lets the same Task continue. When Picky quits with **Keep running after quitting** (Settings → General, on by default in installed release builds) off, or with **Quit and Stop Background Work**, running Tasks are marked interrupted; with it on, a plain quit leaves them running. The next time Picky starts, it tells you once which work stopped and offers to continue it. Resume them with **Continue** on their block or ask Picky; they never restart on their own.

Tasks run as separate local Pi processes with the same sign-ins and plugins as Picky. A Task starts in the folder your request is about, or in your home folder when there is none. Tasks can use the MCP servers available to the main agent, including those set to **Main agent only**, and API tokens from the Vault ([2.11](#211-vault)). Tasks are not a sandbox.

## 6. Drawing screen highlights

While you hold Push to Talk or have Quick Input open, you can click or drag on the screen to mark what you mean, and Picky sends the marks with the captured screenshot. In its replies Picky can point and draw on your screen, and it can walk you through a task one step at a time.

How to use it:

1. Trigger Push to Talk or Quick Input.
2. Click a spot to mark it, or click and drag to draw around an area.
3. Release the input shortcut or submit the text.
4. The marks are mapped into the captured screenshot and sent as context.

Details:

- A click without movement becomes a dot-shaped click mark; dragging turns it into a freehand stroke.
- The app underneath does not receive mouse events while you can draw. The Quick Input panel and the HUD card stay clickable while you draw during **Quick Input** so you can still interact with them; drawing during Push to Talk blocks every other surface, Picky's own panels included; only the screen capsules described below stay clickable.
- Use marks to show which area you mean, and say or type what you want Picky to do with it.
- If macOS refuses the screen capture (for example, Screen Recording is off for Picky), the request is not sent and Picky shows why. Allow Picky in System Settings, then try again.
- Any display whose pixels are about to be sent as context shows a subtle blue edge glow and an **Include this screen with the next request** capsule while you record or type, so you can see which screens will go with the request. Use the capsule's **Cancel** to exclude that display; an omitted display shows **Do not include this screen with the next request** with **Include** to add it back. Only the visible capsule is interactive; its transparent panel area does not block the app underneath. During Quick Input the display it opened on has no capsule; use the screen button at the left of the composer instead. It shows whether any screen goes with the request and, when two or more do, how many. Click it to remove every screen from the request, or, when none is included, to add the screen Quick Input is on. On other displays the capsules still work as above.
- The included display set is frozen when you release Push to Talk or submit Quick Input. Moving the pointer or changing display topology afterward cannot silently add another screen to that submission.
- With **Focused screen only** scope, drawing on a second monitor also pulls that monitor into the context for this turn (its edge glow appears as soon as your mark lands on it), so a highlight on a non-focused display goes with the request too.
- If **Send only marked screens automatically** (**Hub → Settings → Screen and overlays → Screen capture**) is on, a display's screenshot is sent automatically only after you actually draw on that display, and the edge glow appears only once you start drawing. Displays you did not draw on or include yourself send only the transcript and non-visual context fields. Picky still captures the screen locally so you can draw on it. Step-by-step guides ([6.2](#62-step-by-step-guides)) are the exception: each step's new screenshot is sent even when this setting is on.

### 6.1 Picky screen guidance

When a reply refers to a location in a captured screenshot, Picky can point at it or draw boxes, lines, and labelled shapes on that display. Each pointer or drawing appears alongside the sentence that explains it.

To translate on-screen text, Picky draws the translation over the original in the same background color, text color, and size, so buttons, headings, and paragraphs read as if the screen were already in your language. A translation longer than the original widens or shrinks to fit, and a paragraph can extend below its original area. If Picky cannot read the screen pixels, the translation appears in a card beside the original instead. To explain on-screen text, Picky boxes the original and connects it to a note card beside it, numbered when there are several, keeping the original visible.

These overlays are grounded in the screenshot captured for the current turn. Picky validates the current screen pixels before revealing them, hides drawings when the referenced area changes substantially, and can restore them if the original scene returns during narration or within the roughly 30-second recovery window afterward. Drawings that remain after narration show a lower-center **Clear annotations** control. Agent-authored overlays are visual-only and are not added to the conversation transcript.

Turn **Screen pointing & drawing** off under **Hub → Settings → Advanced and diagnostics → Pi runtime → Built-in tools** to stop the main agent from pointing and drawing on your screen, including step-by-step guides. This does not disable the marks you draw yourself during Push to Talk or Quick Input.

### 6.2 Step-by-step guides

When you ask how or where to do something on your screen, for example "where do I turn on two-factor sign-in here?", Picky can walk you through it one step at a time instead of describing every step at once. Guides work with requests that include this Mac's screen. You do each step yourself; Picky never moves your pointer.

Each step shows one action:

- **Click**: a blue ring appears around the spot, Picky's cursor moves beside it, and the reply bubble names that one action (read aloud when spoken replies are on). Click inside the ring. A click anywhere else, in this app or another, leaves the step waiting.
- **Point**: the same ring, for a menu or tooltip that opens when you rest the pointer on it. Keep the pointer inside the ring for a moment.
- **Do it yourself**: for steps with no single spot to click, such as scrolling, typing, dragging, or switching apps, there is no ring. Do what the bubble says, then press **Done**.

While a guide runs, a pill at the top center of the screen shows **Guide step 2**, **Done**, and **Stop guide**. Picky counts the steps as you finish them; it doesn't show a total, because each next step is chosen only after the screen changes. If the main agent's **Stop** pill is showing, the guide pill sits right below it. **Done** works on every step, so you can move on after doing a step with the keyboard or after a click that missed the ring. On a step with no ring, **Done** is highlighted and a hint below the pill says what happens next.

After you finish a step, its ring, bubble, and speech go away at once and the pill reads **Checking the screen**. Picky waits for the screen to settle (one to four seconds), captures it again following your **Screen context** choice, and asks for the next step. Each step's screenshot is sent even when **Send only marked screens automatically** is on, because the guide can't continue without it. The conversation shows a short line such as **Guide step 2 done** instead of the request Picky sent.

A guide ends quietly when:

- Picky answers without another step, because the task is done.
- You press **Stop guide**. While the pill reads **Checking the screen** it has no buttons, but the main agent's **Stop** pill, which appears once Picky starts on the next step, ends the guide too.
- A click or point step isn't done within 60 seconds of appearing, a step with no ring within 3 minutes, or Picky's next step doesn't arrive within 60 seconds.
- You finish the 12th step.
- You stop the main agent with the **Stop** pill or by pressing Escape twice.
- The drawing is cleared or replaced, or the screen under the ring changes, for example when you scroll the spot away.

A guide does not start while Picky is operating an app for you ([16](#16-operating-mac-apps)), and while a guide is on screen Picky only reads other apps; it does not click or type in them.

## 7. Pickle HUD and dock

A Pickle is a dedicated work conversation shown in the Picky HUD dock. Each has its own Pi session, so work can continue in the background while you do other things. Open it to follow progress, read results, send a follow-up, or stop it. Quick questions and background Tasks do not need a Pickle (see [5.2](#52-tasks-and-pickle-choices)).

The dock can be vertical or horizontal and can attach to the screen edge. The vertical dock shows icons and widens to show names and controls when you hover. The horizontal dock shows a row of icons with names and actions appearing on hover. Drag its handle to move it, or double-click the handle to switch orientation.

### 7.1 Dock states

Pickle status can be:

| Status | Meaning |
| --- | --- |
| Queued | Waiting to run. |
| Running | Actively working. |
| Waiting for your input | Needs user input. |
| Blocked | Blocked or paused. |
| Completed | Finished successfully. |
| Failed | Failed. |
| Cancelled | Stopped/cancelled. |

The dock row's glyph color and completion flash reflect these states. A running Pickle shows a ring around its glyph, and a Pickle working through a to-do list shows a ring that fills as items are done. A Pickle armed as the next input target shows the Picky cursor in place of its glyph; a pinned one also shows a pin. Pickles that need you (waiting for input, blocked, failed) show a colored dot on the corner of the glyph, and an unread Pickle shows a blue dot instead. The glyph's eyes change too: sleepy while it waits for input, crossed when it failed, and paused when it is blocked, which also uses a diamond dot, so the states stay distinct without relying on color. A Pickle with a scheduled message or a Cron job tied to it shows a small clock on the lower corner of its glyph, visible even in the collapsed dock; the large dock also shows the next one under the title, such as **Sends in 29 min** or **Runs tomorrow 4:37 PM**. A Pickle whose open PR is managed automatically (see [PR badge and popover](#pr-badge-and-popover)) shows a small GitHub mark on the upper corner of its glyph; a slash through the mark means auto-management is paused.

### 7.2 Dock interactions

| Interaction | Result |
| --- | --- |
| Hover a Pickle | Reveals its name; rest the pointer on it for a second and its archive button appears. In horizontal mode, the shared preview row shows its title, status, and archive button. |
| Click a Pickle | Opens or closes its conversation card. Holding the press longer does the same on release. |
| Drag a Pickle | Reorders dock Pickles, or drags one into / out of a group. The move is committed when you release. Hold it clearly **outside** the dock for a moment and an **Archive** label appears; release there to archive it (macOS Dock style). |
| Right-click / Control-click | Opens the dock context menu. Use **Pin Input to This Pickle** to keep routing voice and Quick Input here, or **Send Next Input to This Pickle** for one message only. The menu also provides Compact, **Move to Group**, **Remove from Group** (for grouped Pickles), Archive, and Stop; Stop is disabled when the Pickle can no longer be stopped. |
| Drag the tab on the dock's inner edge | Resizes the dock between **S**, **M**, and **L** on this display only. The tab appears while the pointer is over the dock. Each display remembers its own size, just like its dock position and orientation; there is no size selector in Settings. |
| Click the ribbon at the top corner of the expanded vertical dock | Pins the dock open on this display: the ribbon turns blue and hangs lower, and the dock no longer collapses when the pointer leaves. Click it again to unpin. Each display remembers its own pin across restarts. The ribbon sits on the name side, opposite the handle, and hides while the dock is collapsed. |
| Click **New** (`+`) | Opens the **New** popover with **Record Meeting**, pinned, frequent, and recent folders, **Choose Folder…**, and **New Group…**. |
| Click the archive box beside **New** | Opens the archived Pickles list, with **Restore** and **Delete** on each row and **Delete all archived Pickles** (see [7.5](#75-archiving-and-undo)). |
| Drag the dock handle | Move the dock along or across screen edges. The dock may tuck partly off-screen, but its handle slot stays visible so it remains grabbable. |
| Double-click the dock handle | Toggle the dock between vertical and horizontal layouts. |
| Click the notch at the bottom (right in horizontal mode) | Minimize the dock to a Picky logo button at the handle end. Click that button to expand the dock, or drag it to move the minimized dock without expanding it. While minimized, a badge on the button counts unread Pickles (the same Pickles that show an unread dot in the expanded dock). |

Number shortcuts (`Cmd + 1`…`9`) apply to the first 9 visible Pickle rows, top to bottom (left to right in horizontal mode), including rows inside expanded groups. Group headers and the members of a collapsed group take no number. While `Cmd` is held, every numbered row shows its badge.

Dock sizes:

| Size | Vertical dock | Horizontal dock |
| --- | --- | --- |
| S | Compact one-line rows | Small icons |
| M (default) | Wider one-line rows with more room for names | Small icons |
| L | Two-line rows with status and time | Larger icons |

If the Pickles do not all fit, scroll through the list; the handle and action buttons stay visible.

### 7.3 Creating an empty Pickle

Click **New** (`+`) in the dock to open the **New** popover. Its subtitle reads "Pick a folder to start a Pickle there":

- Pick a pinned, frequent, or recent working folder to start an empty Pickle there immediately.
- A folder that is the top of a git checkout also has a branch button beside its pin: **Start in a New Worktree** creates a new worktree and branch of that repository and starts the Pickle there. The dock shows a progress row while Picky prepares the worktree. The worktree goes to `~/.worktrees/<repository name>/<name>`, and the branch gets the same random two-word name (for example `brave-otter`), which you can rename later. It starts from origin's default branch after a short fetch, or from the repository's current commit when there is no origin or the fetch fails. The folder lists remember the repository you picked, not the new worktree. Archiving or deleting the Pickle leaves the worktree and its branch in place, and files git does not track (`node_modules`, `.env`) are not copied into it.
- **Frequent** lists folders where 3 or more Pickles started in the last 30 days, most-used first, counting Pickles from the CLI, the main agent, and handoffs too. Each folder appears in only one section. The remove button on a frequent folder resets its count.
- Use the pin button on a recent folder to keep it at the top of the list. Pinned folders stay visible ahead of recents and are not removed by the recent-folder cap. Drag a pinned folder by its grip to change the pinned order.
- Use the unpin button to move a pinned folder back into the regular recent list, or the remove button to hide an unpinned recent folder.
- **Choose Folder…** opens the macOS folder picker for any other folder.
- **New Group…** creates a dock group instead of a Pickle (see §7.4).
- **Record Meeting**, at the top of the popover, starts recording a meeting right away (see [2.10](#210-meetings)). While a meeting is recording it reads **Open Recording** with the elapsed time and opens that meeting's card.

When you start a Pickle this way, Picky creates an empty Pickle for that folder at the bottom of the dock (at the top of the group when you started it from a group) and, if it is visible, opens it automatically.

### 7.4 Pickle groups

Group related Pickles under a header in the dock. A group uses a colored folder icon (filled when collapsed, outlined when expanded). Its name, active Pickle count, and rounded-square color control appear in the expanded vertical dock or the horizontal preview. At size **S** the header has no color square; change the color from its right-click menu. Click the header to collapse or expand the group; its members appear right below it (to its right in horizontal mode). An expanded group's header and members share one card tinted with the group color, so grouped Pickles stand apart from ungrouped ones even when the dock shows only icons. Each display remembers its own expanded or collapsed state. Group names, colors, membership, and ordering remain shared across displays. A collapsed header shows a single blue dot when any member is unread or still needs you (waiting for input, blocked, or failed), even after you read it. A collapsed folder also shows a running badge on the opposite corner while members are working: a ringed Pickle for one running member, or the number running for two or more (9+ beyond nine). The badge hides when you expand the group, because each member row shows its own running ring.

Create a group:

- Click **New** (`+`) → **New Group…**, give it a name, and optionally pick initial Pickles. The group gets an accent color no other group uses where possible; change it later from the header.
- A new group opens expanded. An expanded group with no Pickles shows a **Drop a Pickle** placeholder; drag Pickles onto it, or click it to start a Pickle in that group. In the vertical dock, the placeholder has the same size as a Pickle row, shows **Start Pickle** on hover, and shows **Drop here** while a dragged Pickle is over it.
- In the horizontal dock, an expanded group with Pickles ends in a narrow `+` slot inside its card. Click it to start a Pickle in that group from a recent folder.

Manage membership:

- Ask the Picky main agent to organize existing Pickles. It uses the local `picky` CLI to list groups, create a named group, add/remove exact Pickle session IDs, or ungroup while keeping members.
- Drag a Pickle onto a group to move it in; drag it above the first slot or below the last slot to pull it back out to the top level. The dock previews where it will land and commits the move only when you release.
- Drag a group header to reorder the whole group within the dock. Hold it clearly **outside** the dock and a **Remove** label appears; release there to remove the group (macOS Dock style). A group with active Pickles asks for confirmation before archiving them; an empty group or one whose members are already archived is removed immediately.
- Drag a Pickle onto a collapsed header to add it to that group, or between the rows of an expanded group to place it at that position. Members keep the order you arrange; a new reply does not move a Pickle.

Group header controls (the `+` appears on hover):

| Control | Behavior |
| --- | --- |
| `+` | Opens the recent-folder picker; the new Pickle joins the top of this group. |
| Color square | Opens the color menu. |

Right-click a group header for more actions:

| Action | Behavior |
| --- | --- |
| Rename | Rename the group via a dialog. |
| Color | Pick the group's accent color. |
| Ungroup (keep Pickles) | Remove the group but keep its Pickles in the dock. |
| Delete group and archive Pickles | Remove the group and archive its active Pickles (with confirmation when any are active; no prompt when the group is empty or only has archived members). |

### 7.5 Archiving and undo

Archive methods:

- Rest the pointer on a Pickle row in the dock and click its archive button.
- Use the dock right-click menu → **Archive**.
- Use the conversation card menu → **Archive**.
- Drag it out of the dock and release on **Archive**.
- Press `Cmd + Delete` while its card is open.

If a Pickle has unfinished background work or its status cannot be verified, archiving asks whether to **Archive without stopping**, **Stop and archive**, or **Cancel**. Archiving without stopping hides the Pickle but retains its pending work and any unresolved results; it does not guarantee that work is still running or make the Pickle ready for new input. If stopping or cleanup cannot be confirmed, Picky leaves the Pickle in the dock and shows an error.

After archiving:

- The Pickle leaves the active dock.
- A screen-level **Pickle archived** toast appears.
- Click **Undo** within 6 seconds to restore it. A restored Pickle returns to its place in the dock.

Restore paths after archiving:

- The screen-level **Undo** toast (immediate, time-limited).
- The archive box beside **New** in the dock, which opens the archived list. Each row has a **Restore** button.
- **Hub → Settings → Pickles and workspace → Archived Pickles** (hidden when empty), which shows the same list.
- Asking the Picky main agent to bring it back (e.g. "되살려", "restore that pickle").

Permanently deleting archives:

- Each row in the archived list has its own **Delete** button with a 4-second confirm.
- The dock's archived list also has **Delete all archived Pickles**, which opens a confirmation alert and permanently deletes every archived Pickle, including ones still working or waiting for input, and stops their work. The action cannot be undone. The list in Settings has no such button.
- **Delete archived Pickles after 30 days** (Hub → Settings → Pickles and workspace, on by default): each time Picky starts, every Pickle archived more than 30 days ago is permanently deleted, whatever its status. The same setting deletes the records of the main agent Tasks that finished more than 30 days ago and whose result Picky already received; files a Task changed in your folders are not touched. Turn it off to keep archives and Task records until you delete them yourself. The change applies the next time Picky starts.

### 7.6 Alarms

Ask Picky to tell you something at a time, for example "tell me to leave at 6:20" or "remind me to take a break in 45 minutes", and it sets an alarm, up to 30 days ahead. You can also set one yourself with `picky alarm-add` (see [CLI](#1310-picky-shell-command)). Picky keeps alarms and rings them on its own clock, so an alarm rings on time even while the main agent is busy.

A ringing alarm stays in the dock until you choose **OK** or **Snooze 5 min**:

- **Vertical dock**: the alarm is the top row, above the Pickles. While the dock is collapsed, only the amber alarm icon shows. Expand the dock to read the message, and point at the row to show the two buttons.
- **Horizontal dock**: an alarm icon appears before the Pickles, and the name row stays open with the message and both buttons.
- **Every dock hidden or minimized**: a card shows the alarm at the top right of the screen instead.

When the dock is narrow, the buttons shorten instead of cutting off: **OK** becomes a check mark and **Snooze 5 min** becomes **5 min**. When more than one alarm is waiting, the oldest shows first and a **+N** badge on its icon counts the rest.

When an alarm starts ringing, Picky plays a sound and reads the message aloud once (with **Read replies aloud** off, it shows the message at the cursor instead), unless it is in the middle of a reply or voice input. While the alarm is unanswered, the sound repeats every 5 minutes, up to three times. An alarm whose time passed while the Mac slept or Picky was closed shows as **Missed alarm**, without sound, and offers only **OK**.

An alarm only shows a message. When something must run at a time, such as checking a page or sending a report, ask for a scheduled job instead (see [Plugins](#24-plugins)); for something to keep and act on later, ask for an inbox item.

## 8. Pickle conversation card

Click a Pickle in the dock to open its card. Opening the card focuses its message composer when input is available, so you can type without clicking the input first.

The card contains:

- Header with title, status badge, and menu. Clicking the context percentage opens a popover that can compact the conversation and, when the Pickle's model runs on a subscription shown under Plan limits, lists that plan's session and weekly limits.
- Context line with working folder, Git/PR/link badges.
- **Reply**: hover over your message or an assistant message and click the reply arrow, or right-click the message and choose **Reply**. To quote just part of a response, select the text and use the selection’s reply action. Review or remove the quote above the composer before sending. The agent receives the excerpt, not a link to the message.
- Conversation history as a messenger thread with Markdown-rendered replies and day dividers (**Today**, **Yesterday**, then dates). Hover a bubble to see its send time. Thinking is not shown in the thread (click the line described next to read it in the **Work Process** panel, see [8.13](#813-tool-history-viewer)); while a Pickle is replying, a line under the last bubble shows **Working · <step>** while a tool runs (the shell command title, skill, or delegated agent), or **Reading file**, **Editing file**, or **Writing file** with the file's name, **Preparing next step** while the agent writes out its next tool call, a short writing phrase such as **Choosing words** while reply text streams, and **Thinking** otherwise, with the elapsed time on hover. For up to 5 seconds after a tool finishes, the line reads **Step done** or **Step failed** for that step. The line disappears once the reply finishes, even if background work keeps running.
- Opening a card lands on what you haven't read: the list stops just above the newest reply of the last turn, with the end of the message before it in view, and a long reply opens at its first line rather than its last. While the card is open, new messages move the list only if you haven't scrolled in the last 20 seconds; otherwise **Latest** takes you to the first new message.
- Picky replies always render in full in the HUD, including Markdown tables rendered as cell grids, and can still be opened as reports. A fenced `mermaid` code block holding a flowchart, sequence, state, class, ER, pie, mind map, timeline, or Git graph diagram is drawn as a diagram in the reply, the report viewer, and on your phone; **Show source** switches the block to its text. Wide diagrams scroll sideways, and other Mermaid diagram types stay as code. Hover any reply with at least 150 characters to show its side-panel button, including intermediate replies in the same turn. Replies under 150 characters do not show this button; leading and trailing whitespace does not count toward the minimum. Only user message bubbles keep the **Show more** and collapse controls. A message that went with screen context shows the screenshots it sent under its bubble. Click one to open the image. Hover a thumbnail and click its info button (or right-click it) for the app, window, URL, selected text (two lines at most), screens, and capture time. Screenshots are kept in a temporary folder, so once macOS clears it the thumbnails disappear and only the text remains. On your phone, tap a thumbnail to open it and tap its info button for the same details. The card shows the 5 most recent turns; when older turns are hidden, a **Show 5 earlier turns** pill at the top of the history says how many are hidden and reveals 5 more per click (full history stays in the Pi session file).
- A **Background work** footer while background tasks run; background jobs may keep running after the current response ends ([8.11](#811-background-work)).
- Composer for steer/follow-up input. Attach, terminal panel (`Cmd + E`), and microphone (`Cmd + D`) sit on the left of its toolbar; the model and thinking settings chip sits next to Send.
- Inline question forms when Pi/tools need user input. Answered question forms keep the submitted choices visible and locked, including on the phone; they cannot be submitted again.
- **Working folder not found** when the Pickle's folder was removed (for example, a Git worktree cleaned up after its PR merged). Messages are not sent until you pick where it continues: **Continue in another folder** opens a folder picker, and **Create empty folder and continue** recreates the folder at the same path, without the earlier files. The conversation carries over either way. A Pickle in this state can still be archived.
- A read-only task-progress indicator at the top of the conversation when Pi shares a checklist for the active task. Click it to expand or collapse the task list; once expanded, it stays open while you interact elsewhere in the conversation and closes only when you collapse it or the checklist completes. Completed tasks are marked, the current task shows its in-progress state only while the Pickle is running, and lists with six or more tasks scroll within the expanded panel. As progress advances, the drawer scrolls the current task into view.
- Optional **Local Terminal** panel below the composer. It opens directly to a terminal in the Pickle cwd and does not replace or sync the Pi session.

### 8.1 Header

Header actions:

| Action | Behavior |
| --- | --- |
| Double-click title | Rename the Pickle. |
| Click the input-target badge | Arm or disarm this Pickle as the next input target. Press and hold it to pin it ([4.3](#43-screen-context-target-to-a-pickle)). |
| Click the archive box | Archive the Pickle straight from the header. Also available as `Cmd + Delete`, including when its empty message composer is focused. |
| Open ellipsis menu | Shows the Pickle's actions and completion settings ([9.1](#91-conversation-card-ellipsis-menu)). |
| Click `x` | Close the card. The Pickle keeps running. Also available as `Cmd + W`. |

Renaming saves the Pickle's display name without starting work or changing its Pi session file. You can also type `/name <new title>` directly in the composer or use `picky pickle-rename`. All three update the same Picky name. A Pickle you have not named gets a name from its first message while **Pickle names** is on ([13.3](#133-main-agent-and-models-accounts-and-agents)); a name you give stays until `/new` starts the Pickle over.

The header may also show a context-usage percentage/bar. It gives a quick view of how full the Pickle's context window is. The bar becomes more urgent as usage grows, turning yellow from 50%, amber from 70%, and red from 90%. Hover the title to see token counts when available.

### 8.2 Context line

The context line can show:

- Working folder.
- Repository name.
- Branch name.
- Uncommitted Git insertion/deletion counts beside the branch name. The details popover shows the whole branch diff from its default-branch fork point, with the uncommitted subset in parentheses when they differ.
- Ahead/behind counts.
- Pull request status.
- Link badges from artifacts, such as GitHub, Slack, Notion, Jira, Linear, or generic links. Generic web links display the site's favicon when it is available; otherwise they use the standard link icon.

Interactions:

- Click the line or its chevron to open the details popover, grouped into **Workspace**, **Git**, and **Links**.
- Click the working folder in the details to open Finder; the button beside it copies the folder's path.
- Click the repository name in the details to open its web page when available.
- Click `↑N` to run `git push`.
- Click `↓N` to run `git pull`.
- Click the PR badge to open its popover, and link badges to open external links.

#### PR badge and popover

When a Pickle's branch has a PR, the context line shows a PR badge. A merged or closed PR shows that word after the number and nothing else. An open or draft PR shows the number in the PR's state color (a draft adds **Draft**), then a review icon once the PR is approved or changes are requested (while two or more people are asked to review, the badge shows how many approved, such as **1/2**, until all of them approve; bot reviewers are not counted), the count of unresolved conversations, and a CI icon. A blue dot marks **New activity** (such as a review, a comment, or a CI failure) while **Watch PRs** is on; opening the popover clears it until something new arrives. Press the badge to open its popover.

- The line at the top says why the PR can or can't merge, with the one button that moves it on. When it can merge, press the merge button, named for the repository's default method such as **Squash and merge** (or choose another method from **Choose merge method**, as the repository allows); an inline question confirms the method and the commit you saw before anything is sent, and **Delete the remote branch after merging** is an option there. If checks or reviews still block it and the repository allows auto-merge, **Turn on auto-merge** asks GitHub to merge once the required reviews and CI pass (its arrow picks the merge method); while it is on, the line reads **Auto-merge on** with who turned it on and **Turn off**. **Update branch** brings in the base branch; updating with rebase asks first. Without write access to the repository these buttons are hidden.
- **Reviews**, **Unresolved conversations**, and **CI** are one line each; press a line to open it. Unresolved conversations and failing CI start open. **Reviews** lists each reviewer's verdict (**Approved**, **Changes requested**, **Review requested**), with **Request again** for a reviewer whose review predates newer commits. The conversation and job lists load when the popover opens; gray rows hold their place until they arrive. Up to three unresolved conversations are listed, with a link to the rest on GitHub.
- A new-activity box shows who left what, and says which response style a hand-over uses. **Hand to the Pickle** sends the activity to that Pickle with this PR's style, or the default style when it has none; its arrow lists the styles (the current one is checked) and **Write one and hand over…**, which opens a field for an instruction used this one time only. **Later** folds the box into one line that keeps the button, and the line under it still names the style the button uses. Merged or closed PRs show only new comments from people, for 14 days.
- **Manage this PR automatically** (off by default, locked while **Watch PRs** is off, and gone from merged or closed PRs, which show a one-line note instead) hands new reviews, comments, and CI failures to the Pickle on its own, about two minutes after the first one. It also hands over approvals (including approvals from review bots, with the approver’s name), a CI run where every check passed (once per commit), and a conflict with the base branch (once per commit); without auto-management those only show in the badge and the popover. Turning it on hands over what already stands on the PR at once: an approval, a merge conflict, and the finished CI result of the latest commit. The menu under its title is the response style, shown whether the switch is on or off: choose the style first, and the switch turns auto-management on with it. The settings button beside the switch opens the style's instruction and **Add for this PR only**; **Edit** beside the instruction opens the style in Hub. Changing the style or the note never turns auto-management on again; only the switch or **Resume** does. If Picky could not save a change, one line in the section says so. **Add for this PR only** is one line of your own that goes along with every hand-over of this PR, by hand or automatic, whether or not the switch is on (not with an instruction you wrote for one time). After the same CI job fails five times in a row, its failures are no longer handed over, and the popover says so; auto-management stays on for everything else. After 30 hand-offs in 24 hours, auto-management stops and offers **Resume**. When you ask, a Pickle changes the same switch, style, and note with `picky pr-auto-manage` ([13.10](#1310-picky-shell-command)).
- The footer says when Picky last checked the PR. If the GitHub account signed in now cannot see the PR, the popover says so and the badge drops its review, conversation, and CI marks.
- **Open on GitHub** opens the PR. **Unlink this PR**, in the **…** menu, stops watching it and shows an **Undo** toast for six seconds. An unlinked PR is not linked again by itself; the context line's details list it with **Link again**.

#### Review window

Each Pickle can open a separate window for reviewing its folder:

- The `+N −M` chip opens the uncommitted changes (working tree against `HEAD`, up to 500 untracked files included), the same set the chip counts.
- The branch label in the details popover opens everything the branch changed since it forked from `origin/HEAD`, `origin/main`, or `origin/master`, working tree included.
- The **View changes and files** icon beside the details chevron on the context line (under the title) appears whenever the Pickle has a folder. It opens uncommitted changes when there are any, then the whole branch, and otherwise the file tree.

The top of the sidebar picks what you review. The branch button shows the branch on screen; it opens a picker with a search field that lists this Pickle's branch, branches other Pickles have checked out in their own folders, pinned branches plus the base branch, and a few recent ones. Every other local branch is found by searching. Hover a branch to pin or unpin it; pins are kept per repository. Picking another branch shows its commits without checking it out, and comments written there still go to this Pickle, with the branch named in the message.

Below it, the commit timeline lists **Uncommitted changes** (only for the branch checked out in this Pickle's folder), the commits new on the branch along its first-parent history, and where it branched from the base. The timeline lists up to the newest 100 commits; when the base is further back than that, it ends with **Older commits aren't shown**. A branch with no new commits lists its recent history instead. Click a row to see that commit, or the uncommitted changes, alone. Drag the handles at either end of the selection to include more or fewer commits; the selection follows the pointer and the changes load once you pause. Hovering a row shows **From Here**, which picks that commit through the newest changes. `↑`/`↓` move the selection one row and `Shift + ↑`/`↓` stretch it. Right-click a row to show only it, pick from it, or copy the commit hash. Picking every row from **Uncommitted changes** to the oldest new commit is the same set the branch label opens, and **Uncommitted changes** alone is the set the `+N −M` chip opens. The toolbar line under the title says what is shown. Drag the divider under the timeline to give it more or less height; double-clicking fits the commits again, and the height is remembered for new windows.

The sidebar never shortens a name. The filter field, the **Changed files only** toggle (in **Files**), and the button that expands or collapses every folder sit above the tree, and in **Changes** the header counts viewed files. Searching or showing only changed files keeps the full tree's folder expansion choices separate, so clearing the filter restores them. When a path is wider than the sidebar, the tree scrolls sideways while comment counts and the **Viewed** checkbox stay at the visible right edge. It opens with names starting at the left, and when it follows the file shown in Changes it only scrolls up or down. Drag the divider between the sidebar and the viewer to change its width (200 to 640 points, or less when the window leaves the viewer too little room); the width is remembered for new windows, and double-clicking the divider restores the default.

**Changes** shows every changed file in one continuous list with sticky file headers, in the same folder-first order as the sidebar tree. The layout button in the toolbar switches between one column and side by side (old file on the left, new file on the right); the choice is remembered for new windows. In a pair of removed and added lines, the words that changed get a stronger tint. Diffs over 800 changed lines, lockfiles, string catalogs, and other generated files start collapsed; binary files, files whose mode alone changed, files renamed without edits, and empty files show a notice instead of lines. Marking a file **Viewed** collapses it and counts toward the review progress for the current diff. Files that leave the diff no longer count. A mark is cleared when you pick another selection that includes the file, or when the file's changes differ the next time the diff loads. A new untracked file over about 1 MB shows a partial-content notice even when collapsed; a file that could not be read says so instead of appearing empty. A diff too large to load at once says so; pick a smaller view, such as a single commit. With no uncommitted changes, the empty view offers **Show Whole Branch**.

Unchanged lines the diff leaves out show as a row with buttons in the line-number gutter, where the hunk mark sits otherwise. When 20 or fewer lines are hidden, one button shows them all. A longer gap between two changes has ↓ to show 20 more lines below the change above it and ↑ to show 20 more above the change below it; the top of a file has only ↑ and its end only ↓. Shown lines join the changes around them and work like any unchanged line: you can select them, find in them, and comment on them. The first click in a file reads the file as the diff's new side has it. If the file changed since the diff was loaded, nothing is added and the refresh button is marked instead.

A Markdown file's header has **Code** and **Preview**. **Preview** shows the whole file after the change, formatted like a report, in place of its lines; switch back to **Code** to comment on lines or find text in it. The Files viewer has the same switch for the open Markdown file.

The wrap button in the toolbar wraps long lines at the viewer's width instead of scrolling them sideways, in both viewers and both layouts. A line longer than 400 characters shows its first 400 followed by `…`. A wrapped line keeps its indentation, and its number and change mark stay on its first visual line. The choice is remembered for new windows.

**Files** shows the whole repository tree (or the folder, outside Git), up to 50,000 files, and opens any file with line numbers; a file over about 2 MB shows only its first part. It keeps the branch button and the timeline: the selection from **Changes** stays as a gray range, and the row whose files are shown is highlighted with an eye. At first that is the newest end of the selection, so a selection that reaches **Uncommitted changes** shows the current files and otherwise the files as they were in its newest commit. Click a row, or use `↑`/`↓`, to see the files at another point without changing the selection in **Changes**; a new selection there brings Files back to its newest end. Comments written in Files count lines in the version shown. When that version is the one the diff ends on, changed lines are marked in the gutter: green for added, amber for modified, and a red wedge where lines were removed. The previous/next arrows jump between changes, and **Show in Changes** in the header opens the same file in the diff.

Right-click a diff file header, a sidebar file row, or the file viewer's path for **Open in Default App**, **Show in Finder**, and **Copy Path** (folders offer **Show in Finder** and **Copy Path**). The file viewer header has the same two open buttons for every revision; on an older commit they open the current file on disk. For a deleted file, opening is disabled and **Show Folder in Finder** shows its closest remaining folder.

Switching between **Changes** and **Files** brings each one back to where you were reading. Another selection starts the diff at its first file, and a new window after you close this one starts both at the top.

Press `Cmd + F` to search the current viewer. In **Changes** the search covers collapsed files too and expands the file of the match you move to. `Cmd + G` moves to the next match and `Cmd + Shift + G` to the previous one.

While the review window is the active window, new repository changes mark the refresh button instead of replacing the code while you read. Click it when you are ready to load the new changes.

Code is colored for Swift, JavaScript, TypeScript, JSON (including `.jsonc`), shell scripts, HTML, CSS, SCSS, YAML, Python, Go, Markdown, TOML, Dockerfile, HCL, Terraform, and OpenTofu (`.tofu`), SQL, Rust, Java, C, C++ (`.cpp`, `.cc`, `.cxx`, `.hpp`, `.hh`, `.hxx`), C#, Objective-C (also used for `.h` headers), PHP, Lua, XML (also `.plist`, `.xib`, `.storyboard`, `.svg`, `.xsd`, `.xsl`, `.xslt`, .NET project, resource, and XAML files such as `.csproj`, `.props`, `.targets`, `.resx`, and `.xaml`, files named `web.config`, `app.config`, `nuget.config`, or `packages.config`, Xcode schemes, workspaces, entitlements, privacy manifests, and `.stringsdict`, and XLIFF), Vue, Kotlin, and Ruby, including files known by name such as `Podfile`, `Fastfile`, and `Cargo.lock`. Code inside another language takes its own colors: fenced code blocks in Markdown, `<script>` and `<style>` in HTML, the HTML around `<?php ?>` blocks in PHP, the script, style, and template expressions in Vue, tags and attributes in C# `///` doc comments (the text keeps the comment color), C# strings after a comment such as `// lang=json`, C++ raw strings whose delimiter names a language such as `R"sql(...)sql"`, and C declarations in Lua `ffi.cdef`. Other files stay in the plain text color. Colors appear a moment after the lines when a file is large.

Drag across code in either view to select text, then press `Cmd + C` to copy it. Click or drag in the line-number gutter to open an inline comment editor right below the selected lines; a selection that spans hunks keeps to the first one, since the lines between hunks are hidden. In the side-by-side layout, the half you start in decides whether the comment is on the old or the new code. `⌘↩` adds the comment and `esc` cancels. From the keyboard, `Return` or `c` opens the editor for the selected lines. If you start a comment while an unfinished one with text is out of view (another selection, a collapsed file, or the other viewer), the unfinished text is saved as a comment instead of being lost. Saved comments can be edited or deleted until they are sent. Each comment belongs to the version of the file its line numbers count in: the working tree, a commit, or, for removed lines, the commit they were removed from (`HEAD` or the fork point when you wrote it, or the parent of the oldest commit you picked). It shows wherever that version is on screen, so after the Pickle commits, a comment on a removed line appears in that commit rather than on other lines. The bar under the viewer is one row: it says what will be sent with **Send to Pickle**, or, while nothing is pending, how to add a comment and a quieter **Send Overall Comment Only**; if a send fails, the bar says so until the next send or until nothing is left to send. Either button (`⇧⌘↩`) opens a confirmation that lists every unsent comment, including ones from another selection, with **Delete** for each, and a box for the optional overall comment, where `Return` starts a line, `⌘↩` sends, and `esc` closes (the box is locked while a send is on its way); **Message the Pickle receives** shows the exact text, where each file names the version its line numbers count in and the commented lines are quoted. For a renamed file, comments on removed lines name its path in the old commit. Sending delivers the comments and the overall comment as one follow-up; comments added or edited while that send is in progress stay pending for the next send. A running Pickle receives it after its current response; an idle Pickle starts on it right away. Unsent comments and the overall comment are kept when you close the window and when Picky quits or updates, and come back the next time you open that Pickle's review. Deleting the Pickle discards them and closes its review window. Comments already sent are not kept.

### 8.3 Composer behavior

The composer stays pinned to the bottom of a resized Pickle card. It uses one bordered surface: the editor, then any attachment chips, then the actions along the bottom. A single settings chip opens the model, thinking level, fast mode, and completion notification controls. `Control + P` and `Shift + Tab` cycle the model and thinking level without opening the settings. Each picker can save the current value as the default for new Pickles. Resumed Pickles keep the model and thinking level stored in their Pi transcript instead.

When the Pickle's current model supports provider fast mode, its settings offer a fast mode control. Turning it on asks the provider for faster replies at a higher price, for GPT-5.4 and later on the **ChatGPT / OpenAI Codex** account. Other accounts, including **Anthropic / Claude**, do not offer it. The first time you turn it on, a short notice explains the extra cost and asks you to confirm; once you confirm, it does not appear again in any Pickle. Cancelling leaves fast mode off. The choice belongs to that Pickle only, survives restarts, and stays when you switch to a model without fast mode, where the control hides and requests go out unchanged. New and duplicated Pickles always start with fast mode off.

Picky checks for available models when it starts a Pickle and when you open the model picker, respecting Pi's `PI_OFFLINE` setting. If it cannot refresh the list, previously available models remain selectable. To update the AI support included in Picky, update Picky itself; updating a separate Pi installation does not update the app.

The model picker has a search field and follows Pi's effective `enabledModels` scope. **All models…** edits the global scope in `~/.pi/agent/settings.json` with an explicit Apply action. A project override is identified but left unchanged, and scopes containing globs, thinking suffixes, or unresolved model IDs remain read-only to avoid destructive rewrites. A configured default model may start outside the scope; Picky marks it as outside while still allowing it as the initial model. If the scope changed elsewhere while the editor was open, **Apply** is refused and **Reload** loads the latest scope.

A control stays disabled while its change is in flight, and a failed change shows a warning icon next to the settings chip. The editor starts two lines tall and grows through four lines as you type, temporarily expanding the card, then scrolls internally from the fifth line onward.

| Session status | Default Return action |
| --- | --- |
| running / queued / waiting_for_input | Steer this agent. While only background tasks are still running after the reply, Return sends a follow-up. |
| completed / blocked | Send follow-up. |
| cancelled | Resume with a steer. |
| failed | Steer the same Pickle. The error bubble also offers **Continue** or **Retry**. |

When a runtime request fails, its error bubble shows **Continue**. Continue keeps the existing Pickle transcript and resumes it with a short continuation, so it does not re-send the original request or intentionally repeat completed work. If Pi rejected the original request before it was delivered, the bubble shows **Retry**, which sends that original request again instead. When the request was rejected because no AI account is connected, the bubble says so and also offers **Connect account**, which opens **Connected accounts** in Settings; connect an account, then use **Retry**.

When the sign-in of the account in use has expired or was signed out, the bubble names the account and offers **Sign in again**. It opens the provider's page in your browser and renews that account without leaving the conversation; **Cancel sign-in** stops waiting. Nothing is sent by itself afterwards: press **Continue** to pick up where the work stopped. If the browser signed in to a different account, Picky adds it to your accounts, keeps using the expired one, and says so; switch accounts in Settings to use the other. Other failures, such as a lost connection, a usage limit, or an unavailable model, are described in a sentence, and **Show details** opens the original error text with a button to copy it. Picky's own conversation in the Hub and Quick Input offers the same actions when a request to the main agent fails. On the phone, the message asks you to sign in on your Mac.

For manual diagnosis, the card menu's **Copy resume command** reopens the same session in your own terminal.

If a Pickle's previous run does not shut down, Picky restarts the Pickle on its own. A banner above the composer shows **Restarting this Pickle**, then **Pickle restarted**; work that was in progress does not continue, but you can keep the conversation going. If the restart fails, the banner reads **This Pickle can't continue** and offers **Duplicate and continue**, which starts a new Pickle with the same conversation. A message you send while the Pickle is restarting or has no runtime stays in the composer, with the reason it did not go out. A background task whose stop could not be confirmed stays listed as status unknown and does not block new messages.

A submitted message appears immediately as a dimmed bubble while delivery is pending. Once accepted, it becomes the normal message in the conversation. If delivery is rejected, the pending bubble disappears and the draft is restored. If Picky cannot confirm the send, it says so; send the message again if it does not appear in the conversation.

If Picky restarts during a response, the interrupted Pickle stops and is marked blocked; send another message to continue. The conversation says that a restart stopped it and quotes any steers or follow-ups that were waiting, which are not sent. A finished answer remains completed if only its subsequent context compaction was interrupted.

Keyboard behavior inside the composer:

| Key | Action |
| --- | --- |
| Return | Submit default action. |
| Shift + Return | Insert newline. |
| Option + Return | Submit follow-up when available. |
| Escape | Cancel dictation; dismiss autocomplete; cancel editing a scheduled message; if this Pickle is the input target, clear the target; otherwise stop an active session and keep the draft; steers and follow-ups still queued stay on hold in the scheduled list (see below). Esc in the composer never closes the card. |
| Tab | Accept selected autocomplete. |
| Shift + Tab | Cycle thinking level. |
| Control + P | Cycle model forward. |
| Control + Shift + P | Cycle model backward. |
| Up / Down | Navigate autocomplete when it is open. Otherwise, Up on an empty draft recalls your earlier messages one at a time and Down walks forward, back to an empty draft. In a multi-line message the arrows move the cursor until it reaches the first or last line. Editing a recalled message stops browsing. |
| Option + Up | Pull queued messages back into the composer and clear the queue. Refused while a queued message carries screen images, which the composer cannot hold. |
| Cmd + D | Start or stop dictation into the composer. |

#### Queued steers and scheduled messages

A steer sent while the Pickle is busy appears in the thread right away as your message, dimmed until the Pickle takes it. Under it, **Edit** pulls it back into the composer and **Cancel send** removes it after a confirmation. A steer that carries screen images offers only **Cancel send**.

Follow-ups and timed messages wait outside the thread, in a one-line **scheduled** bar above the composer that shows the count and the next delivery. Click it to open the list grouped by when each message goes out. Each row offers **Send now**, **Edit** (the text moves into the composer; Return saves), and **Delete** with an inline confirmation. A message that sends images (screen captures, or image files attached in the composer) shows small thumbnails at the start of its row and the image count at the end; click a thumbnail to open the image. An image whose file is gone shows in the count only. Editing a waiting message changes its words and keeps its screen captures. Cron runs scheduled for this Pickle appear in the same list in time order, with their repeat rule; they are read-only here, and hovering one offers **View in Calendar**.

#### Stopping with queued messages

Every way to stop a Pickle (the composer's stop button or Esc, the HUD, the card header, the card menu's **Stop task**, and the phone) treats queued steers and follow-ups the same way: nothing goes into the composer, and every queued message is held, in the order you sent them, in a **Held when you stopped** group at the top of the scheduled list, which opens the next time you see that Pickle's composer. Each held message keeps its own screen images (the row shows how many). **Send now** sends it with those images once, **Edit** changes its words and keeps the images, and **Delete** discards it. Nothing is sent until you choose. On the phone, held messages show in the room with the same three actions. An image you attached in the composer travels as its file path inside the message text, so it stays in place. If the screenshot files of a held message are gone (macOS clears temporary files after a while), **Send now** refuses and says so instead of sending the words alone; delete it and send it again.

#### Send when

The chevron on the right of the send button opens **Send when**:

| Option | Delivery |
| --- | --- |
| After this reply (`Option + Return`) | Queued as a follow-up for when the current reply ends. |
| In 15 min / In 1 h | That long after you pick it. |
| Tomorrow at 10:00 AM | The next calendar day at 10:00, even shortly after midnight. |
| Custom time | Opens a date and time picker in the same menu. |

In **Custom time**, the date menu lists the next two weeks; **Other date…** opens a month calendar for dates up to a year ahead. Type the time (for example `15:30`, `1530`, `3pm`, or `오후 3시`) or pick it from 15-minute steps. A time typed without AM/PM means the next time it occurs on the chosen day. **Schedule** stays disabled for an unreadable or past time.

Timed options need the delayed action plugin; without it they stay visible but disabled, with an **Install** link. Timed messages cannot carry screen context, so they are disabled while it is armed. Attachments go along as file paths. The menu is unavailable while you edit a scheduled message. A timed message keeps the time you picked.

### 8.4 Steer vs follow-up

- **Steer**: changes or directs what the currently running/failed/cancelled agent should do next.
- **Follow-up**: starts a new continuation after a completed/blocked turn, or queues a follow-up where supported.

The UI chooses the default based on session status. `Option + Return` can force follow-up when available.

With the **Auto delivery** plugin on (**Hub → Plugins → Extensions**, off by default; its card stays under Recommended while it is on, with **Remove** to turn it off), Picky picks the delivery of a plain send to a working Pickle itself. It reads the message and what the Pickle is doing, and then sends additions to the current task as a steer, or stops the task and delivers the message right away when you ask it to hold off, rule something out, change direction, correct a misunderstanding, or give it what it is waiting for. A reply that is being written stops at once; tools that are running get 10 seconds from when they started, unless the message says the running step must not finish. A stop for your message adds no line to the conversation: your message follows right after the work so far. The decision takes about a second. Auto delivery never holds a message until the task ends; only you choose that, as a follow-up with `Option + Return`, and it is never changed. The model that decides is the Fast task level's unless you choose one in **Hub → Settings → Accounts and agents → Models → Message auto delivery**.

### 8.5 Bash execution mode

If the composer text starts with `!` or `!!`, Picky visually switches into Bash execution mode.

| Prefix | Meaning |
| --- | --- |
| `! command` | Run bash; include output in agent context. |
| `!! command` | Run bash; exclude output from agent context. |

The command runs without asking the agent anything. Its output appears in the conversation as it runs, with the exit status when it ends.

Visual cues:

- Composer border changes color.
- Left badge shows **BASH** or **PRIVATE**.
- Send icon changes to a play icon.

Safety behavior:

- If attachments are present, Picky prevents accidental bash execution by treating the message as a normal prompt.

### 8.6 Slash command autocomplete

Type `/` in the composer to show slash command suggestions: `/new`, `/name`, `/compact`, and `/reload`, then the commands of your Pi extensions, prompt templates, and skills. `/tree` opens the Pickle message rewind picker instead of sending the text to Pi. Pi's other terminal commands, such as `/model` and `/settings`, are not offered.

A submitted slash command appears in the conversation with the command name as a header and its arguments as the body. A command that fails is marked **Failed**.

Suggestions follow the caret: they appear whenever the caret sits inside the leading command token, even when more draft text follows. Accepting a suggestion replaces only the typed command part and keeps the rest of your draft, so you can place the caret at the start of an existing message and prepend a command without losing your text.

Controls:

- Up/Down: move selection.
- Tab or Return: accept selected command.
- Escape: dismiss suggestions.

### 8.7 File mention autocomplete

When file mention syntax is detected, Picky suggests files relative to the Pickle cwd.

Suggestions open automatically for `@` mentions. A bare path token such as `.`, `./src`, or `docs/guide` does not open the panel on its own, so ordinary prose like a sentence-ending period stays untouched; press Tab to request path completions for the token at the caret.

Controls:

- Tab: request path completions when no suggestion is selected.
- Up/Down: move selection.
- Tab or Return: accept selected suggestion.
- Escape: dismiss.

Directory suggestions can keep the autocomplete open so you can continue drilling down.

### 8.8 File and image drops

Drop files or screenshots anywhere on the Pickle card to attach their file paths, or pick files with the paperclip button in the composer toolbar. You can also paste an image from the clipboard into the composer, such as a screenshot taken with `Control + Shift + Command + 4`; Picky saves it like a dropped image. Text on the clipboard, even when it comes with an image, pastes as text.

Behavior:

- Dropped and pasted items become attachment chips below the text in the composer.
- Chips can be removed before sending.
- On submit, attachment paths are appended to the message.

A pasted `picky://` link, such as one copied from an inbox item or a meeting, becomes a chip with the item's title, and the sent bubble shows it as a reference line. A link to something that is not on this Mac says so and is sent as written. A link pasted into a `!` or `/` command stays text.

### 8.9 Notify on completion

The composer settings chip (it shows the model, such as `opus-5-6 · medium`) opens **Pickle settings**, whose **When done** section holds three independent toggles for successful completion:

- **Report to the main agent**: report completion to the main agent.
- **Send a macOS notification**: show a macOS completion notification. No notification appears while the Pickle's card is open. `Cmd + N` toggles only this channel. If the Pickle finishes while Picky is quit and its work keeps running in the background (**Keep running after quitting**, Settings → General, on by default in installed release builds), the notification becomes an Inbox item from that Pickle, **<Pickle title> finished**, in Picky's app language. The next time Picky opens, it tells you about those items in one notice (unless the background work itself restarted in between; the items stay in the Inbox either way). Opening that Pickle while it shows its unread dot, on the Mac or the phone, marks its items handled; with **Mark as unread** off for that Pickle, handle the items in the Inbox yourself.
- **Mark as unread**: show the Pickle's unread dot in the dock when it completes. Turn it off for a Pickle you never want to be alerted about; failures and questions still mark it, because both wait on you. Turning it off also clears a dot the last completion left.

Enable either notification channel, both, or neither for each Pickle. The conversation menu exposes the same toggles (**Report completion to the main agent**, **Notify in macOS when complete**, and **Mark as unread when complete**), and `picky pickle-notify` reads or changes the two notification channels from the CLI. **Hub → Settings → Notifications, permissions, and privacy** supplies defaults only when a new Pickle is created; changing those defaults does not change existing Pickles.

Both defaults are off on a fresh install, so a Pickle that completes sends no report or notification until you enable a channel. Whether macOS notifications remain in Notification Center follows **System Settings → Notifications → Picky**. Clicking a notification opens that Pickle in the HUD without opening Hub; reopening Picky from its Dock icon still brings Hub forward.

### 8.10 Inline questions and confirmations

When Pi or an extension asks for input, Picky shows an inline question bubble.

Supported controls:

- Confirm: **Allow** / **Cancel**. Picky's own confirmations, such as Gmail actions, read **Allow** / **Don't allow**.
- Select: choose one option, or **Skip**.
- Input/editor: type a response and submit, or **Skip**.
- Question form:
  - radio
  - checkbox
  - free-text
  - optional **Type your own** entries
  - several questions in one form, one step at a time with **Previous** and **Next**

Click an option to select it. In a list of options, the first nine show their number; when the question has keyboard focus, press `1`–`9` to select or toggle an option, and `Return` to submit or go to the next question.

A finished question shows **Answered** or **Skipped**. An answered question form stays in place with your answers locked; other finished questions collapse to one line. Click the header to collapse or expand it.

### 8.11 Background work

The **Background work** footer above the composer names the state of the current work, such as **Running** or **Needs attention**. Expand it to see each task with its state and time (elapsed while it runs, duration once it ends); when the card is compact, the list opens in a popover. Subagent launches are listed under **Subagents**, with a count per state and one row per launched agent, named by its agent type when available; finished agents stay listed until the whole launch is done. The conversation does not repeat subagent launches or background bash completion notifications. Use **Tool History** to inspect the recorded calls and results.

After a response is stopped, a Pickle with only unprocessed background results waits for input instead of showing **Running**. The footer reads **Awaiting resume**. The results stay available for a follow-up message to resume processing.

When background tasks are running, Stop asks first: **Stop response only** leaves those tasks running, and **Also stop background tasks** ends both. When only background tasks are left, Stop asks you to confirm **Stop background tasks**. During automatic retries, the presence line stays visible and shows the attempt, the seconds left until the next try (counting down), and the provider's error. A Pickle room on your phone counts down the same way.

If the Mac goes offline in the middle of a model request (the lid closed or Wi-Fi dropped), the request waits for the connection instead of failing: the presence line reads **Waiting for internet**, and the work continues on its own once the Mac is back online. Stop ends the wait. A model running on this Mac or your local network does not wait.

### 8.12 Extension message bubbles

Other extension messages, such as `web-search-content-ready` or `prompt-suggest-lite-status`, can appear in the conversation with their `customType` label. Long messages start collapsed, showing the first line of each blank-line separated block (up to ten lines) and the number of hidden lines. Click the header to expand the full output, or right-click and choose **Copy Text** or **Open as Report**.

Extension notices show up to four lines or 180 characters; **Expand** shows the rest in the bubble.

### 8.13 Tool History viewer

An open activity summary in a Pickle card lists its tool calls, one line each. Click a line to open that call in the side panel beside the card, the same panel `Cmd + R` uses for reports. Click the presence line of a running turn to open the **Work Process** panel there instead: the current request's thinking, in the order the model sent it, with its tool calls in between (a long run of calls folds to the first two and a count). Click a tool line in it to open that call; click the presence line again to close the panel. Thinking is shown as the model sent it, so some models show only a summary, and it is kept only while the request runs. The panel shows the call's command or arguments, a line of facts (exit code, lines read, matches, diff size), and what the call produced, with notes Pi wrote for the model turned into those facts. The up and down buttons, or `Option + Up` and `Option + Down`, step through the block's calls; `Esc` or `Cmd + W` closes the panel. When there is no room beside the card, the calls open in the **Tool History** window instead, and the panel's window button (**Open in Tool History**) moves them there. A block whose calls are not stored shows a count per kind of tool; clicking it opens the window.

The **Tool History** window helps inspect what the Pickle actually did. Its toolbar searches the calls (`Cmd + F`) and filters them by category or to **Failures only**. The record survives Picky restarts, and the menu beside the title switches between **This turn** and **Whole conversation**.

It can show:

- Tool calls in the order they ran, each in one category for filtering: read, bash, edit, write, or other. Known tools show their key argument as the title, such as a `grep` pattern and path or a `web_search` query; unknown tools show their tool name.
- Tool status and duration.
- Full tool results inline when you expand a call, with **Copy all**, the call's **Input**, and the raw **Tool response**.
- Edit diffs for file changes where available.
- Dedicated layouts for todo-list updates and answers to question forms. Subagent launches list the launched agents; batch and chain entries keep the complete list even when their task text is long.

File paths shown for read/edit/write entries are clickable: absolute (including `~`-prefixed) paths open directly, and relative paths resolve against the session's working directory. Clicking opens the file with its default app; a right-click menu offers **Open**, **Reveal in Finder**, and **Copy path**.

When Pi's `read` tool reads an image, the conversation shows a thumbnail with the filename. Click it to open the local file, or right-click to reveal it in Finder or copy its path. Picky keeps only the file's path; if the file is moved or deleted, the thumbnail reads **Image not found**.

File links in conversation messages also resolve relative paths against the Pickle's working directory, not Picky's own directory. Absolute and `~`-prefixed paths work too. If a local file cannot be found or opened, Picky reports the problem instead of silently ignoring the click.

## 9. Pickle menus

### 9.1 Conversation card ellipsis menu

The Pickle card menu contains:

**Shortcuts**

| Menu item | Shortcut | Description |
| --- | --- | --- |
| Copy resume command | — | Copy a `pi --session ...` resume command. |
| Sync from Pi session | — | Refresh the HUD card from the on-disk Pi session file. |

**Settings**

| Menu item | Description |
| --- | --- |
| Report completion to the main agent | Toggle whether successful completion is reported to the main agent. |
| Notify in macOS when complete | Toggle the Pickle's macOS success notification independently. |
| Mark as unread when complete | Toggle whether a successful completion marks the Pickle unread. Failures and questions always mark it. |

**Conversation**

| Menu item | Description |
| --- | --- |
| Duplicate | Start a new Pickle with the same conversation. Available when the Pickle has a Pi session file. |
| Rewind message… | Go back to an earlier message or answer in the conversation (see [§9.4](#94-message-rewind)). Available when the Pickle has a Pi session file. |
| Compact | Ask Pi to compress older session context (see [§9.3](#93-compaction-ux)). Available only when the Pickle is not running, queued, waiting for input, or already compacting. |
| Stop task | Stop the current work and move queued text back to the message field. Queued screen images cannot be restored. |
| Archive | Archive the Pickle. |

To rename a Pickle, double-click its title in the header. The archived Pickle list opens from the archive box in the dock, not from the card menu; see [§7.5](#75-archiving-and-undo).

### 9.2 Dock right-click menu

Right-click or Control-click a Pickle in the dock to open a smaller context menu:

- **Pin Input to This Pickle** / **Unpin Input**: Route all subsequent Picky voice and Quick Input messages to this Pickle until you unpin it. The pinned item shows a checkmark.
- **Send Next Input to This Pickle** / **Cancel Next Input Target**: Route only one Picky voice or Quick Input message to this Pickle. Hidden while the Pickle is pinned.
- **Compact**: Ask Pi to compress older session context. Available under the same conditions as the card menu's **Compact**.
- **Move to Group** / **Remove from Group**: Put the Pickle in another dock group or take it out of its group. Each appears only when it applies.
- **Archive**: Archive the Pickle.
- **Stop**: Stop the Pickle's current work. It is disabled once the Pickle is done, failed, or cancelled.

### 9.3 Compaction UX

Selecting **Compact** asks Pi to compress older session context so the Pickle can continue with a cleaner transcript.

What you will see:

- While compaction is running, the card shows a **Compacting…** overlay. The composer remains editable and accepts steer or follow-up messages; submitted messages appear in the queue and run in submission order after compaction finishes.
- Use `Option + Up` if you want to pull those queued messages back into the composer and clear the queue before they run.
- Screenshots attached to a queued message cannot be put back into the composer, so while one is queued Picky refuses the `Option + Up` restore and says why, rather than silently dropping them.
- On success, a **Conversation compacted** system row appears in the conversation with the token change (for example `128k → ~21k`; the after value is Pi's estimate). Expand the row to preview Pi's compaction summary, and use **Open as Report** to read the full summary.
- On failure, an error bubble explains the reason; queued messages are still released so they are not stranded.

When the VCC Compaction plugin handles `/compact` for a Pickle (it compacts without a model call), Picky also offers compaction after a pause. Once the Pickle is idle, its context fills 60% of its context window or more, and the model provider's prompt cache for it has expired (Anthropic keeps it 5 minutes by default, OpenAI 30 minutes for GPT-5.6 and later), a **Prompt cache expired** notice appears above the composer: your next message would make the model read the whole conversation again. **Compact** compacts it first; **Continue as is** hides the notice until the Pickle's next model request, and so do sending or scheduling a message from the composer and a compaction from the notice that failed.

### 9.4 Message rewind

Selecting **Rewind message…** opens a picker that lists the conversation on its current branch, oldest first: the messages you sent (on the right) and the answer that closed each turn (on the left), each with a short cleaned-up preview and a relative time. Hover a row for a longer preview. The list opens on the newest rows. You can open the same picker by typing `/tree` in the composer and submitting it. Use `↑` and `↓` to move between rows, `Return` to confirm, and `Esc` to close.

Pick where the conversation should stop:

- **An answer** keeps the conversation up to and including that answer. Everything below it is removed, and the input box is left as it was. The button reads **Keep up to here**.
- **One of your messages** removes that message and everything after it, and puts the message's text back in the input box so you can edit it and send it again. If you were already writing something, the message is added after it instead of replacing it. The button reads **Edit and resend**.
- The newest answer cannot be picked because nothing follows it. The newest message of yours can be picked when it has no answer yet, which is how you take back a message you sent by mistake.

Right after a rewind, a row above the input box says how many messages were rewound and offers **Undo rewind**. Undo puts the removed messages back (and takes back any text the rewind put in the input box). The row goes away once the conversation moves on, whether you send from the input box, by voice, from your phone, or from the `picky` command, or when you rewind again. Undo stops working after Picky restarts or once the Pickle has sat idle for several minutes; pressing it then reports that the undo failed, and the row goes away.

The rewind is written to the Pi session file, so the conversation stays rewound after Picky restarts. The branch you left stays in the file but no longer shows in the card.

Rewind requires a Pi session file, so it is unavailable for sessions that have not produced one yet. If the Pickle is mid-turn, the active turn is stopped before rewinding.

## 10. HUD keyboard shortcuts

These work when a Pickle card/HUD panel is active.

| Shortcut | Action |
| --- | --- |
| Cmd + W | Close the open Pickle card; keep the dock and session running. |
| Escape | When no text input is focused, stop the opened Pickle if it is running, queued, or waiting for input, or close the card if it is idle. Cmd+W always closes. |
| Return | Focus the active composer when no text input is focused. |
| Cmd + 1…9 | Open or close the Pickle in that visible dock row, counting rows inside expanded groups. |
| Cmd + Shift + `[` | Cycle to previous Pickle. |
| Cmd + Shift + `]` | Cycle to next Pickle. |
| Cmd + R | Open or close the latest agent response in the report side panel. |
| Cmd + N | Toggle the Pickle's macOS completion notification only. |
| Cmd + E | Toggle the **Local Terminal** panel below the card composer while the conversation stays visible above. It opens directly to a terminal in the Pickle cwd. It is not the Pi session; use it for ad-hoc commands. |
| Cmd + K | Toggle screen-context target for the active Pickle. |
| Cmd + D | Start or stop dictating into the Pickle's composer while it has keyboard focus (see [4.2](#42-dictating-into-a-pickle)). |
| Cmd + Delete | Archive the focused Pickle, including from its empty message composer. With draft text or text composition in progress, the composer keeps the key for editing instead. Other text fields and the terminal also keep the key. |

Holding Command can reveal shortcut badges on relevant HUD controls.

## 11. Resume a Pi session in your own terminal

Picky has no Pi terminal of its own. When you want the raw Pi TUI, Picky gives you the command to open the same session in your terminal, and reads what you did there back into the HUD card.

This needs a separate Pi installation, so that the `pi` command works in your terminal. It keeps its own sign-in apart from Picky's ([2.7](#27-settings)).

From a Pickle card:

1. Card menu → **Copy resume command** copies `cd <cwd> && pi --session <file>`.
2. Paste it into your own terminal and work in the Pi TUI.
3. Card menu → **Sync from Pi session** pulls the new transcript back into the HUD card. Picky reports how many messages were added, and the card status updates with them. If the terminal conversation cannot be merged, the card shows **Conversation not synced** and stays as it was.

From the always-on Picky main agent, open **Hub → Conversation**, then the **…** menu → **Copy resume command**. Hub has no **Sync from Pi session**, so what you do in the terminal does not appear in the Hub conversation.

These actions need a Pi session file: until there is one, the card menu items are disabled and the Hub item is hidden.

The `Cmd + E` **Local Terminal** panel is a plain shell in the Pickle cwd. It never attaches to the Pi session and never triggers a sync.

## 12. Report viewer

Open a report when you want to inspect a full Markdown response outside the compact HUD card.

Ways to open:

- `Cmd + R` on an active Pickle with a latest response.
- The open button that appears above a reply's send time when you hover the bubble. Its icon shows where the report will open: the left or right side of the card, or a window.

Where it opens:

- A report opens in a side panel attached beside the visible Pickle card, on the side away from the dock (with the dock at the top or bottom, the side with more room). Opening the same message again closes the panel; opening another message swaps its content.
- `Esc` or `Cmd + W` closes the side panel (Esc closes the panel before it stops or closes the card). **Open in Window** moves the report into a window.
- When there is no room beside the card, or no card is visible, the report opens as a window instead. If the card had no room beside it, the window says so for a few seconds; make the card narrower to get the side panel.
- Report windows are grouped per Pickle: each Pickle gets one window with a tab per message. The title bar shows the Pickle's dock group color, its name and group, and an **Open Pickle** button. A Pickle's window reopens at its last position from the current run; new windows cascade off open ones.

Report viewer features:

- Markdown rendering.
- Outline (table of contents) navigation. When a report has two or more headings, a toggle appears in the header (also `Cmd + Shift + O`) to show a section list; a wide viewer pins the outline beside the text, and a narrow one overlays it. Your last outline visibility choice is remembered.
- In-report search (`Cmd + F`) that highlights matches and jumps between them with Enter / Shift + Enter.
- **More → Show in Finder** reveals the backing report file.
- Copy Markdown to clipboard.
- Persistent zoom.

Where reports live and when they go away:

- Every time you open a report, Picky writes a Markdown copy under `~/Library/Application Support/Picky/GeneratedReports/` named after the source message ID. Opening the same message again overwrites the same file rather than creating a new one.
- On each app launch Picky sweeps that folder and deletes Markdown files older than **30 days** (last modified). Non-`.md` files and subfolders are never touched, so anything you drop in there by hand stays put.

Report shortcuts:

| Shortcut | Action |
| --- | --- |
| Cmd + F | Search within the report. |
| Cmd + Shift + O | Toggle the outline (when the report has 2+ headings). |
| Cmd + `=` | Zoom in. |
| Cmd + `-` | Zoom out. |
| Cmd + `0` | Reset zoom. |

## 13. Settings reference

Where Picky keeps your data and API keys on this Mac, and every Hub Settings group, card, and setting with its choices and defaults.

#### Where your data lives

Picky keeps its own data under one durable folder. Conversations also leave Pi session files in your Pi folder (`~/.pi/agent/sessions`), and memories live in `~/.pi/memory`. The main parts:

```text
~/Library/Application Support/Picky/
  Settings/settings.json    — every preference except API keys (plain JSON)
  Core/settings.json        — agent settings (models and reasoning levels, agent name,
                              built-in tools, default Pickle folder, completion alerts);
                              this copy wins over Settings/settings.json
  Workspace/                — main agent cwd, seeded AGENTS.md, optional .pi/*
  sessions/                 — Pickle session history (active + archived)
  picky.json                — main agent runtime state (compaction summaries, etc.)
  GeneratedReports/         — Markdown copies of reports (swept after 30 days)
  Auth/                     — Claude, ChatGPT, and Google AI Ultra sign-ins Picky keeps (see 2.7)
  Host/picky.db             — inbox items, alarms, meetings (transcripts, notes, actions),
                              and Vault item settings and use records
                              (values stay in the Keychain)
  Host/meetings/            — meeting recordings and imported files, kept until you delete them
  Host/inbox-attachments/   — copies of files attached to inbox items
  Logs/                     — Picky's log files
```

Short-lived files are written outside this tree, to the per-user temporary directory, so they do not accumulate in the durable folder: screenshots (`Picky/Screenshots` under that directory), images you drop or paste into a composer, and working files for meeting transcription. macOS clears that directory on its own schedule. Skills that come with Picky are installed in your Pi folder (`~/.pi/agent/skills` by default), not here.

**API keys typed into Settings are stored in the macOS Keychain**, one item per key under service `com.jonghakseo.picky.secrets` (accounts such as `OPENAI_STT_API_KEY`, `ELEVENLABS_TTS_API_KEY`, `AZURE_OPENAI_API_KEY`, `GROQ_STT_API_KEY`), not in `settings.json`. Custom base URLs and other voice settings stay in `settings.json`. If `settings.json` still holds a key in plain text, Picky moves it into the Keychain at launch and rewrites the file without it. A key already saved in the Keychain wins, and the copy in the file is discarded. A key the Keychain refuses is removed as well, so type it again in Settings. If the Keychain refuses a key you type in Settings, the field keeps it and the voice section keeps showing **Save changes** while you stay in that section. When Picky needs a credential, it resolves it in this order: **(1) the key saved in Settings, (2) the corresponding environment variable, (3) a consolidated Keychain entry at service `com.jonghakseo.picky.azure-openai` (account `AZURE_OPENAI_VOICE_CONFIG`)**, so env and that entry are *fallbacks*, not overrides. You populate the consolidated Azure entry by hand (for example with `security add-generic-password`). After going back to an older version, its Settings shows these keys as empty until you enter them again; a key entered there moves back into the Keychain when you update.

**Reinstalling Picky.app keeps everything above.** macOS only replaces the bundle in `/Applications`; the Application Support tree and any Keychain entries you populated survive. Installing a newer Alpha package by hand does not touch your settings, sessions, or workspace either.

---

Hub Settings is one scrollable page with jump links for seven groups. The links stay pinned at the top as you scroll, so you can switch groups without returning to the page title. Each group is a set of cards; a card's summary says what its choices affect.

| Group | Cards |
| --- | --- |
| General | App language, **Open Picky at login**, **Keep running after quitting**, appearance, text sizes, and **Updates**. |
| Accounts and agents | **Connected accounts**, **Main agent** (name, working folder, `AGENTS.md`), and **Models** (preset, main agent, new Pickles, Task models, and the background-work models for memory cleanup, meeting notes, Meeting with Picky, Pickle names, and Message auto delivery). |
| Voice and input | **Speech recognition**, **Meeting transcription**, **Meeting helpers**, **Spoken replies**, **Shortcuts**, and **Sending to a working Pickle**. |
| Screen and overlays | **Screen capture**, **Cursor**, **Bubbles**, and **Recording and sharing**. |
| Pickles and workspace | **Work folders** and **Archive**. |
| Notifications, permissions, and privacy | **Alerts**, **Permissions**, and **Data** (optional AI work classification and the local-data notice). |
| Advanced and diagnostics | **Pi runtime** (Pi paths and built-in tools), **Operate apps** (shown while that tool is on), and **Diagnostics**. |

### 13.1 General

| Setting | Values | Notes |
| --- | --- | --- |
| App language | System default, English, 한국어 | Most UI retranslates immediately. Some macOS-owned surfaces require relaunch. |
| Open Picky at login | Toggle | On by default for a new install: Picky registers it when this switch is first shown (the last setup step, or here), so macOS's "Login Item Added" notice arrives next to the switch. Also shown in the first-run checklist. Shows the state in System Settings > General > Login Items; Picky never turns it back on after you switch it off there or here. If macOS still needs your approval, the row says so and offers **Open Login Items**. |
| Keep running after quitting | Toggle | On by default, also for existing users who never changed it; a switch you turned off stays off. The first time Picky starts with it on, macOS shows a "Background Items Added" notice for Picky. When on, quitting Picky leaves Pickles and the main agent working, and scheduled jobs keep running with Picky's accounts and model; Picky registers a background item, which System Settings > General > Login Items lists under Picky. Turning it on takes effect the next time Picky starts (the Quit button reads **Restart** until then). If macOS still needs your approval, the row says so and offers **Open Login Items**; until you allow it, Pickles stop when Picky quits. While it is in effect, the row offers **Restart Background Work**, which applies settings read only at start (such as the Pi folder) and interrupts running work after asking. Turning it off asks first, stops the background work at once, and removes the background item. Only installed release builds show this switch. |
| Appearance | Light or Dark | Also available from the sidebar footer. |
| Theme | **Reset to Picky's Look** | Shown only while a [theme](#themes) is applied, with the theme's name. Resetting asks first, then removes the theme and Picky's copies of its images and brings back Picky's own colors and icons. A removed theme can't be restored. |
| App text size | 90%–130% | Changes text in Picky's windows: Hub, the HUD, Quick Input, and report and review windows. While Hub is open, **View → Font Size** in the menu bar does the same with `Cmd + =`, `Cmd + -`, and `Cmd + 0`. |
| Report text size / Terminal text size | 70%–250% | Text in report windows, and in command and tool output. |
| Update channel | Stable or Beta | Does not change which updates this app gets. See [13.8](#138-updates-general). |
| Check for updates automatically / New version | Toggle / button | Checks every 4 hours for a newer version. See [13.8](#138-updates-general). |

#### Connected accounts (Accounts and agents)

The **Connected accounts** card lists **ChatGPT / OpenAI Codex**, **Anthropic / Claude**, and **Google AI Ultra** independently, each with its accounts and the one in use. Sign-in, the ChatGPT code sign-in, several accounts, switching, and disconnecting are described in [2.7](#27-settings).

### 13.2 Shortcuts (Voice and input)

| Setting | Default | Notes |
| --- | --- | --- |
| Push to Talk | Control + Option | Hold to start voice; release to send. |
| Quick Input | Double-tap Control | Opens quick text composer near cursor. |
| Focus Pickle | Left Command + Right Command | Opens the first unread Pickle on the cursor's display and gives its HUD keyboard focus; with none unread, the most recently opened Pickle. |

Use **Change**, then **Save changes** or **Cancel**. Conflicts are rejected. **Restore all defaults** → **Restore** puts all three back.

**Pause Shortcuts** in the same card turns the three shortcuts off until you turn it back on or Picky restarts ([3.1](#31-pausing-shortcuts)). It takes effect at once and is not saved.

### 13.3 Main agent and models (Accounts and agents)

The **Main agent** card holds the agent's name, its working folder, and its instructions. The **Models** card holds the preset, the models for the main agent, new Pickles, and the three Task levels, and the models for **Background work**.

| Setting | Values / behavior |
| --- | --- |
| Agent name | See **Agent name** below. |
| Main agent working folder | Applies to captured Picky context and the next Picky session. Defaults to the seeded Picky workspace at `~/Library/Application Support/Picky/Workspace`. Must be an existing directory. See **Customizing the Picky workspace** below. |
| AGENTS.md | **Open AGENTS.md** opens the main agent's instructions in its working folder. Edits apply after you reset the conversation or restart Picky. See **Customizing the Picky workspace** below. |
| Preset | Sets the main agent's model and reasoning, the model and reasoning for new Pickles, every Task level, and the **Meeting notes** model (the preset's Fast model) at once. **Claude subscription** uses Claude Opus for the main agent (lowest reasoning) and new Pickles (Medium), and Claude Haiku (High), Opus (Medium), and Opus (High) for Tasks. **OpenAI subscription** uses gpt-6.3-astra for the main agent (lowest reasoning) and new Pickles (Medium), and gpt-6-luna (High), gpt-6.3-astra (Medium), and gpt-6.3-astra (High) for Tasks. **Automatic** returns all of them to automatic. Changing any of them afterward shows the preset as **Custom**. A **Meeting notes** model left on **Follow Fast level** counts as the preset's Fast model, so the preset still shows. Running Pickles and Tasks keep their models. When you connect your first account before using Picky, and every model is still automatic, Picky applies that account's preset for you. If a model was already usable, you had chosen one, or you already have conversations or Pickles, nothing changes. |
| Main agent model | **Automatic (Pi default)** or a model you pick. |
| Main agent reasoning level | Off, Minimal, Low, Medium, High, Extra High, Maximum. |
| Fast mode | Off (default) or On. Asks the provider for faster replies at a higher price, and applies only while the main model supports fast mode (the same models as the Pickle lightning button). Disabled when the selected model is known not to support it. |
| New Pickles model | **Automatic (Pi default)** or a pinned initial model for newly created Pickles, including ones created through the CLI. Resumed Pickles keep the settings saved in their transcript, and a running Pickle can still change its own model. |
| New Pickles reasoning level | Automatic (Pi default), Off, Minimal, Low, Medium, High, Extra High, Maximum. Applies as the initial setting for new Pickles; on a model without Maximum, the Pickle runs at the model's highest level. |
| Task models | One model and reasoning level for each Task level: **Fast** (simple, well-defined work), **Balanced** (most work), and **Powerful** (hard or broad work). The main agent picks the level when it starts the Task, and uses **Balanced** when it does not say. **Automatic** follows the account of Picky's own model, and the menu shows what it runs now. Fast, Balanced, and Powerful use Low, Medium, and High reasoning on gpt-6-luna, gpt-6.3-astra, and gpt-6.3-astra for ChatGPT accounts (gpt-6-luna, gpt-6.1-sol, and gpt-6.3-astra for OpenAI API accounts), or on Claude Haiku, Sonnet, and Opus for Anthropic; other accounts use Picky's own model and change only the reasoning level. Choosing only a model keeps the level's automatic reasoning. **Preset** above sets these levels together with the main agent and Pickle models. Changes apply to Tasks that start next. If you're signed out of a chosen model, Tasks at that level don't start and Picky says why. A Pickle's subagents run on the same levels; each role's level is set under **Hub → Plugins → Extensions → Subagents → Role settings**. |
| Automatic memory cleanup | **Follow Balanced level** (default) uses the Balanced Task level's model and reasoning, or choose a model. It never falls back to Pi's default model; if the chosen model can't be used, the cleanup fails and the Memory page says why. |
| Meeting notes | **Follow Fast level** (default) uses the Fast Task level's model, or choose a model. Under **Background work**, next to **Automatic memory cleanup**. This model writes a meeting's notes and action items, and the briefings before meetings; its reasoning level is always the Fast level's. It never falls back to Pi's default model. |
| Meeting with Picky | **Follow Fast level** (default) uses the Fast Task level's model, or choose a model. Under **Background work**. This model writes what the persona says in a Meeting with Picky ([2.10](#210-meetings)), with reasoning off or at the lowest level the model allows so the answer starts quickly. |
| Pickle names | On (default) or off, and the model that names Pickles: **Follow Fast level** (default) uses the Fast Task level's model, or choose a model. Under **Background work**. A new Pickle without a name gets one from its first message, written in that message's language with the least reasoning the model allows; the turn does not wait for it. A name you give (renaming, `/name`, a title a hand-off or the CLI sets) stays. If the model fails, Picky tries again on the Pickle's next message. Picky's sessions leave out the **Auto name** plugin; Hub offers to remove an installed copy. |
| Message auto delivery | **Follow Fast level** (default) uses the Fast Task level's model, or choose a model. Under **Background work**. This model decides how a plain send to a working Pickle is delivered, and is used only while the **Auto delivery** plugin is on ([8.4](#84-steer-vs-follow-up)). |

Screen capture settings are in **Screen and overlays** ([13.7](#137-screen-overlays-notifications-and-privacy)), the input-target delivery choice is in **Voice and input** ([13.6](#136-voice-stt--tts-voice-and-input)), and the Pi paths are in **Advanced and diagnostics** ([13.9](#139-advanced-and-diagnostics)).

#### Agent name

The name belongs to this Mac installation and is shared with paired phones. It does not rename the app, your Pickles, the `picky` CLI, or the internal `picky` / `main` identifiers.

- On a new install, the Dashboard also asks what to call your agent, with **Use this name**.
- Edit **Agent name**: **Save changes** and **Cancel** appear while the field differs from the saved name. **Cancel** discards only the unsaved edit; leaving the field does not save it. When no edit is open and the saved name is not Picky, **Reset to Picky** saves the default name.
- Names support 1–24 characters, including Korean and emoji, up to 256 UTF-8 bytes. Leading/trailing whitespace is removed and Unicode is normalized. Empty names, internal line breaks, tabs, and hidden control characters are rejected. Names do not need to be unique.
- A saved name updates sender labels and remote room titles. Once the agent confirms receipt, new replies use it; the current response, recording, speech playback, conversation, and background work continue unchanged. While disconnected, the app keeps the saved name and applies it after reconnection. A failed apply can be retried without saving again.
- Earlier message text and delivered notifications are not rewritten. Future phone notifications use the current name, which may appear on the lock screen. The name can also be sent to the selected AI provider and, where supported, the transcription provider as a recognition hint. Apple Speech and ElevenLabs do not use this hint.
- A malformed name field displays as Picky without rewriting the file on load. An explicit later settings save writes that fallback alongside your requested changes.
- An unreadable settings file is not treated as a new install. Fix the file and use **Try again**; the name editor does not delete or replace it. Other invalid settings, such as a missing workspace folder, must also be corrected before saving.
- Change the name in Hub, not in `AGENTS.md`, a natural-language request, or `picky pickle-rename`. Resetting the conversation does not reset the name. A session resumed directly in an external Pi terminal does not receive Picky's current-name contract automatically.

#### Customizing the Picky workspace

The Picky main agent runs in a workspace folder so Pi automatically loads any `AGENTS.md`, `.pi/extensions`, `.pi/skills`, and `.pi/prompts` you drop in there. Picky seeds a default `AGENTS.md` with the always-on persona on first launch. How Picky chooses between a direct answer, a Task, and a Pickle is built in (see [5.2](#52-tasks-and-pickle-choices)); add rules to `AGENTS.md` only for specific kinds of work, such as "always hand hotfixes for this repo to a Pickle".

Default location:

```text
~/Library/Application Support/Picky/Workspace
```

What lives there:

- `AGENTS.md` — Picky's persona and rules for specific kinds of work. Edit freely; Picky never overwrites your changes. Delete the file and relaunch Picky to reseed the default. An unedited default from an earlier release is updated to the current default automatically.
- `.pi/extensions/`, `.pi/skills/`, `.pi/prompts/` — optional Pi customization that augments Picky exactly the way Pi loads them in any other cwd.

The seeded `AGENTS.md` instructs the main agent to keep itself in sync with how you talk to Picky:

- Persistent rules and preferences ("from now on do X", "apply this rule", "add/update/remove this instruction") — the agent follows the request for the current turn and edits `AGENTS.md` directly under the most relevant section, then tells you which section was changed.
- Pickle execution guidance (default cwd or repo path for a kind of task, fixed procedures/checklists, preferred skills/MCPs, naming conventions, what to include in `instructions`) — written into a dedicated `## Pickle execution` section so it is loaded on every main-agent turn instead of stashed in memory.
- One-off facts and scratch notes — kept out of `AGENTS.md` and saved to Picky's memory ([2.6](#26-memory)).

In practice you can shape Picky just by talking to it ("from now on, start Pickles for my shop project in `~/Projects/shop`") and let Picky persist the rule. You can still hand-edit `AGENTS.md` whenever you want full control.

To run Picky with a completely different persona or workflow set, change **Hub → Settings → Accounts and agents → Main agent → Main agent working folder** to any folder that contains its own `AGENTS.md` and `.pi/*` subdirectories.

### 13.4 Pickles and workspace

| Setting | Values / behavior |
| --- | --- |
| Default working folder | Where new Pickles start when you don't pick a folder (**Work folders** card). Defaults to the Picky workspace folder. Must be an existing directory. |
| Pinned work folders / Recent work folders | The folders the new-Pickle folder picker offers. Unpin a pinned folder or remove a recent one here. |
| Delete archived Pickles after 30 days | On by default (**Archive** card). Also deletes the records of main agent Tasks that finished more than 30 days ago. See [7.5](#75-archiving-and-undo). |
| Archived Pickles (N) | Shown only when something is archived, and collapsed each time you open Settings. Expands to the same restore/delete list available from the HUD, so you can manage archives without leaving Settings. |

The model and reasoning level for new Pickles are in **Models** ([13.3](#133-main-agent-and-models-accounts-and-agents)).

### 13.5 Built-in tools (Advanced and diagnostics)

**Advanced and diagnostics → Pi runtime → Built-in tools** expands into a switch for each built-in capability that adds dedicated agent context. Creating Pickles, and listing, steering, stopping, archiving, and grouping them, are always available to the main agent, so they do not appear as switches.

| Tool | Default | What turning it off does |
| --- | --- | --- |
| Screen pointing & drawing | On | The main agent stops pointing and drawing on your screen, including step-by-step guides ([6.2](#62-step-by-step-guides)). Marks you draw yourself still work. |
| Read user guide | On | The agent stops consulting this manual for questions about using Picky. Switching it either way interrupts the main agent's current reply and starts a new main conversation that carries a summary of the old one. |
| Operate apps | On | Refuses every request to operate other apps, from the main agent, Pickles, and Pi terminals ([16](#16-operating-mac-apps)). |

**Screen pointing & drawing** applies from the main agent's next request without interrupting the current one. Turning **Operate apps** off takes effect at once: the next request to operate an app is refused, even during a reply already under way.

### 13.6 Voice (STT & TTS, Voice and input)

Picky supports Apple/macOS built-in, OpenAI direct (`api.openai.com`), Azure
OpenAI, and ElevenLabs for speech recognition and synthesis. **Groq** is an
additional transcription-only provider with a free tier. **Edge TTS
(Online)** is an additional playback-only, explicit opt-in provider; it sends
spoken response text to Microsoft Edge Read Aloud.
Each provider's relevant settings appear only when that provider is selected.
The **Meeting transcription** and **Meeting helpers** cards in this group are described in [2.10](#210-meetings).

| Setting | Values / behavior |
| --- | --- |
| Speech recognition service | Apple Speech (default), Groq (free), OpenAI, Azure OpenAI, ElevenLabs. Each provider shows a one-line note on cost and where speech is sent. Apple Speech transcribes on this Mac when the language supports on-device recognition and through Apple's servers otherwise, and offers a **Switch to Groq** shortcut. macOS refuses on-device recognition while Dictation is off (System Settings → Keyboard), so the card warns **macOS Dictation is off** when it looks off, and a failed dictation names that cause with **Open Dictation Settings**. Groq uses Whisper through `api.groq.com/openai`. OpenAI uses `gpt-4o-transcribe` against `api.openai.com`. Azure OpenAI uses your deployment URL. ElevenLabs uses `scribe_v2` against `api.elevenlabs.io`. |
| Read replies aloud | On (default) or off (**Spoken replies** card). When off, text replies still appear but audio playback is skipped. Long narrated replies can begin playing sentence by sentence while the remaining response is still streaming. TTS reads rendered Markdown text rather than syntax markers (`**`, headings, list prefixes, or link destinations); inline code text is read, while fenced code blocks and anything in parentheses are skipped. A URL is spoken as "a link" and a file path as "that path". |
| Speech playback service | macOS Speech (default), OpenAI, Azure OpenAI, ElevenLabs, Edge TTS (Online, explicit opt-in; playback only). macOS Speech uses the system voice on this Mac. OpenAI uses `gpt-4o-mini-tts` against `api.openai.com`. ElevenLabs uses `eleven_flash_v2_5` with the Korean female voice Kyung against `api.elevenlabs.io` by default. If OpenAI, Azure OpenAI, ElevenLabs, or Edge TTS fails, the rest of that reply is read with macOS Speech. |
| Choose voice | Opens the system Spoken Content settings to pick the macOS Speech voice. |
| Skip speech while the Mac is muted | Off by default. Shown for OpenAI, Azure OpenAI, and ElevenLabs. When on, Picky checks the Mac's output before each sentence and sends no synthesis request while it is muted, so those sentences cost nothing; narration still advances on silent timing. Unmuting makes the next sentence audible. Volume 0 is not treated as muted, because some Multi-Output and virtual devices report 0 while still playing. |

Groq STT fields (when Speech recognition service = Groq):

- API key (`gsk_…`), saved in the macOS Keychain rather than `settings.json`, like every provider key below; copying `settings.json` to another Mac does not carry the keys. A new key applies to the next dictation. Leave empty to fall back to `GROQ_API_KEY` from the environment. When no key is entered, Settings shows a three-step guide and an **Open Groq console** button (`console.groq.com/keys`).
- **Check connection** sends one second of silence to Groq and reports success with the response time, a rejected key (401/403), a usage limit (429), or a network/HTTP failure. Picky does not switch to Apple Speech automatically when the limit is reached.
- When dictation hits a Groq usage limit, Picky says so by name, adds how long to wait when Groq reports it (about N min or hr), and points to **Settings → Voice and input** to switch service. It does not retry by itself, since each retry would spend more of the same limit.
- Model: **Accuracy first** (`whisper-large-v3`, default) or **Speed first** (`whisper-large-v3-turbo`). Both share the same free limits.
- Spoken language: Detect automatically (default), Korean, English, Japanese, or Chinese.
- Free tier (limits set by Groq): 2,000 requests and 8 hours of audio per day, 2 hours of audio per hour, 20 requests per minute. Limits apply per Groq organization and are shared with meeting transcription through Groq.

Frequent words (Groq, OpenAI, and Azure STT):

- **Frequent words** — comma- or newline-separated spellings sent as transcription hints, default `Picky, Pickle` (with `피키, 피클` added when the app is in Korean). At most 40 terms are sent: the agent's name first, then your words in order, then the automatic hints, so words past the limit in a long list are dropped.
- **Also send the current app and window names** — on by default. When off, only the agent's name and the frequent words are sent as hints.

OpenAI STT fields (when Speech recognition service = OpenAI):

- OpenAI STT API key (`sk-…`). Like Groq, Settings shows a key guide, an **Open OpenAI console** button, and **Check connection**.
- OpenAI STT model — leave blank for the recommended `gpt-4o-transcribe` default
- OpenAI STT preferred language — ISO-639-1 code or empty for auto detect
- OpenAI STT base URL — empty uses `https://api.openai.com`. Set this to point Picky at any OpenAI-compatible HTTP server (LocalAI, openai-edge-tts, Together, Groq, self-hosted inference, etc.). A trailing `/v1` is stripped automatically. Picky speaks the standard `/v1/audio/transcriptions` protocol — proxy stability is your responsibility.

OpenAI TTS fields (when Speech playback service = OpenAI):

- OpenAI TTS API key (`sk-…`; leave empty to reuse the STT key, then the `OPENAI_API_KEY` env)
- OpenAI TTS voice — `alloy` (default), `ash`, `ballad`, `coral`, `echo`, `fable`, `onyx`, `nova`, `sage`, `shimmer`, `verse`, `marin`, `cedar`
- OpenAI TTS model — leave blank for `gpt-4o-mini-tts`
- OpenAI TTS base URL — same semantics as STT base URL above

Azure STT fields (when Speech recognition service = Azure OpenAI):

- Azure STT transcription URL — full deployment URL from the Azure portal
- Azure STT API key
- Azure STT preferred language

Azure TTS fields (when Speech playback service = Azure OpenAI):

- Azure TTS speech URL
- Azure TTS API key — leave empty to reuse the STT key
- Azure TTS voice

ElevenLabs STT fields (when Speech recognition service = ElevenLabs):

- ElevenLabs STT API key
- ElevenLabs STT model — `scribe_v2` (default); `scribe_v1` is deprecated
- ElevenLabs STT language — ISO-639-1 or 639-3 code, or empty for auto detect

ElevenLabs TTS fields (when Speech playback service = ElevenLabs):

- ElevenLabs TTS API key — leave empty to reuse the STT key, then `ELEVENLABS_API_KEY` from the environment
- ElevenLabs TTS voice ID — leave blank for `ELEVENLABS_VOICE_ID` from the environment, then `JQaWvPoEUkcuOTfxFYpJ` (Kyung - Warm, Calm & Clear, a Korean female voice that works with both `eleven_v4` and `eleven_flash_v2_5`)
- ElevenLabs TTS model — leave blank for `eleven_flash_v2_5` (low latency, supports Korean). `eleven_v4` also works; `eleven_v4_turbo` is not supported. Each sentence starts playing as its audio arrives
- ElevenLabs TTS output format — leave blank for `pcm_24000`. Playback streams raw PCM, so only `pcm_<sample rate>` values are used (`pcm_44100` needs the ElevenLabs Pro tier); any other value plays as `pcm_24000`
- ElevenLabs TTS base URL — leave blank for `https://api.elevenlabs.io`

> **Edge TTS (Online, explicit opt-in; playback only).** Choose **Edge TTS
> (Online)** in the Speech playback service menu, then select a language and voice. If the voice list cannot be loaded, Settings shows the saved voice and **Retry**. This unofficial service may change or become unavailable.

**Sending to a working Pickle**

| Setting | Values / behavior |
| --- | --- |
| Sending to a working Pickle | **After current response** (default) or **During current work**. Controls how Push to Talk and Quick Input reach a Pickle you chose as the input target. **After current response** waits for its current turn to finish; **During current work** sends the request while it works, to adjust its direction. An idle Pickle starts immediately with either option. |

### 13.7 Screen, overlays, notifications, and privacy

**Hub → Settings → Screen and overlays** holds the **Screen capture**, **Cursor**, **Bubbles**, and **Recording and sharing** cards. **Hub → Settings → Notifications, permissions, and privacy** holds **Alerts**, **Permissions**, and **Data**.

**Screen capture**

| Setting | Values / behavior |
| --- | --- |
| Screen context | **All screens** or **Focused screen only** (default). With **Focused screen only**, Picky captures the display the cursor is on, plus any display you draw on during that turn. |
| Send only marked screens automatically | Off (default) or On. When on, Picky automatically sends only the screens you marked with click and drag during Push to Talk or Quick Input. Screens you explicitly include are sent even without marks, and each step of a step-by-step guide sends its screenshot ([6.2](#62-step-by-step-guides)). Picky still captures the screen locally so you can draw on it. |
| Screenshot quality | 1× 1280 px, 1.5× 1920 px (default), 2× 2560 px longest edge. Higher quality reads small text better but uses more image tokens. |

**Cursor**

| Setting | Default | Meaning |
| --- | --- | --- |
| Show Picky Cursor | On | Shows the cursor buddy overlay. |
| Smooth cursor follow | On | Enables springy cursor-follow animation. |
| Idle animations | On | Enables idle cursor animations. |

If **Show Picky Cursor** is off, smooth follow and idle animations are disabled. Picky still shows a minimal waiting indicator near the system cursor while a cursor-side request is in flight, then hides it again when the response arrives or the request ends. While Picky operates an app for you, its cursor appears at each element it acts on regardless of this setting ([16.4](#164-while-picky-works-and-stopping-it)).

While the Mac App Store is the frontmost app, Picky temporarily hides its floating windows (the cursor, the dock and cards, Quick Input, and reply bubbles) and brings them back when you switch away. macOS suppresses secure purchase confirmations whenever another app's window overlaps them, so this keeps App Store purchase sheets working while Picky runs.

**Bubbles**

| Setting | Default | Meaning |
| --- | --- | --- |
| Recognized speech text | On | Shows the bubble with the speech Picky recognized. |
| Main agent reply text | On | Shows the main agent's reply bubble. |
| Reply text size | Default | **Small**, **Default**, **Large**, or **Extra large** text in the reply bubble next to the cursor, with a preview. The bubble widens with the text so lines wrap in the same places. |

**Recording and sharing**

| Setting | Default | Meaning |
| --- | --- | --- |
| Show overlay in recordings and sharing | Off | When on, other apps' screen recordings, screenshots, and screen sharing (for example the Screenshot app, Command-Shift-5, or a video call) show Picky's cursor, its bubbles with what you said and the replies, your highlights, the capture border, and the stop and guide pills. When off, those apps leave them out. While it is on, capturing a single window with Screenshot may pick an empty Picky window. The screenshots Picky sends to the model leave the overlay out either way, and drawings Picky makes on screen (boxes and targets) show in recordings either way. |

**Alerts**

| Setting | Default | Meaning |
| --- | --- | --- |
| Completion reports to the main agent | Off | Default main-agent completion reporting for newly created Pickles. |
| macOS completion notification | Off | Default macOS completion notification for newly created Pickles. |
| Failure notification | On | Show a banner when a Pickle fails. |
| Input needed notification | On | Show a banner when a Pickle waits for your answer or confirmation. |

The two completion defaults are independent and do not modify existing Pickles. Change an existing Pickle's controls in its composer or conversation menu.

**Permissions**

Each row says what the permission is for and shows **Allowed** or **Not allowed**. A row that is not allowed adds **Open System Settings**, which opens the matching pane; for Screen Recording and Accessibility it also shows the panel with the Picky app to drag into the list ([1](#1-first-launch-and-prerequisites)). **Screen content** adds **Request access** instead, which asks from within Picky.

| Permission | Used for |
| --- | --- |
| Screen Recording (**Screen & System Audio Recording** on macOS 15 and later) | Including what you're looking at in a request. |
| Microphone | Hearing your voice when you speak a request. |
| Accessibility (**Device Control and Data Access** on macOS 27 and later) | Calling Picky with a shortcut from other apps, and operating an app when you ask Picky to ([16](#16-operating-mac-apps)). |
| Screen content | Checking, after Screen Recording is allowed, that Picky can capture the screen. |

**Data** holds **AI work classification** (off by default) and a notice. When classification is on, Picky sends each Pickle's title, up to five short excerpts of your messages, the names and counts of the tools it used, activity counts, the number of changed files, and the number of subagents to a model provider you are signed in to, so your statistics can be sorted by kind of work; this may use your model quota or cost money. Turning it off stops sending new work and keeps existing classifications. The notice says that conversations, Pickle history, and settings stay on this Mac by default, and when you use an AI or voice provider, the selected request text, audio, or screen context may be sent to that provider.

### 13.8 Updates (General)

| Control | Values / behavior |
| --- | --- |
| Update channel | Stable or Beta. This setting does not change which updates the installed app gets. Install the matching release to move between Stable, Beta, or Alpha. |
| Check for updates automatically | On by default; checks every 4 hours. The check only reads the available version; it never downloads. |
| New version | **Check for updates** runs a manual check, and the result appears beside the button: **Checking…**, **Up to date** with the installed version, **Couldn't check for updates** (the button becomes **Try again**), or the newer version that is available (the button becomes **Install Update**). Otherwise it shows when Picky last checked. |

When a newer version exists, the Dashboard shows it under the greeting. **Update** on the card, or **Install Update** in Settings, checks again and downloads the newest version available at that moment, so a release published after the notice appeared is the one you get. The download is reported on the card; when it finishes, Picky asks before restarting, and if any Pickle is still responding or has a question waiting for your answer, it says how many. Restarting stops those responses and cancels those questions, and conversations are kept. If you choose **Later**, the card stays hidden for that version.

A version that is downloaded but not yet installed is installed the next time you quit Picky.

Alpha builds do not check for or install updates; install the next trusted alpha package manually.

### 13.9 Advanced and diagnostics

**Pi runtime**

| Setting | Values / behavior |
| --- | --- |
| Pi binary | Optional path to the `pi` executable; leave empty to let Picky find one. Picky runs the Pi that comes with it, so this path is used only as a fallback for scheduled jobs. |
| PI_CODING_AGENT_DIR | Optional Pi coding-agent directory for Pi sessions and extension/skill installs. Leave empty to use the launch environment's `PI_CODING_AGENT_DIR`, then fallback to `~/.pi/agent`. Must be an existing directory when set. Extension/skill installs pick it up immediately; running Picky/Pi sessions apply it after restarting Picky. |
| Built-in tools | See [13.5](#135-built-in-tools-advanced-and-diagnostics). |

After a saved change to `PI_CODING_AGENT_DIR`, Settings shows **Restart Picky to apply these changes.** with **Restart**, so you don't have to reopen Picky yourself.

**Operate apps** appears while the **Operate apps** built-in tool is on. It holds **Action speed**, **Auto-allow or deny Chrome connections**, **Count as away after**, **Ignore keep-awake tools**, and **Apps Picky won't operate** ([16.3](#163-settings)).

**Diagnostics** holds **Unresponsive app diagnostics** (on by default; Picky saves diagnostic samples to the `Logs` folder when it stalls, and after about 10 seconds without responding shows **Picky is not responding** with **Restart Picky**; a change applies the next time Picky starts), **Manage picky command** (see [Picky shell command](#1310-picky-shell-command)), and **Reset work classifications**. Resetting classifications asks for confirmation and affects only the locally stored work-classification data; it does not delete Pickles or their conversation history. With **AI work classification** on, Pickles may be sent for classification again.

### 13.10 Picky shell command

**Manage picky command** → **Install shell command** (**Advanced and diagnostics → Diagnostics**) installs, reinstalls, or uninstalls the `picky` launcher at `/usr/local/bin/picky`; macOS asks for an administrator password when that folder is not writable. At launch, Picky also installs it quietly when the folder is writable, nothing is there yet, and you have not uninstalled it before. When the command still runs another copy of Picky.app, for example after you moved the app, **Dashboard** shows **`picky` points at a different Picky.app** with **Reinstall**. After installing the shell command, use it to drive Picky from a terminal or hardware automation. The Picky main agent and Pickles can run `picky` without this installation.

Ordinary terminals, resumed Pi sessions, Pickles, and subagents must omit `--from-main`; it is reserved for the live Picky main agent's inspect and manage commands. The main agent creates its own Pickles with its `pickle_delegation` tool, which keeps the Pickle's card in the main conversation, so `picky pickle-create --from-main` is rejected. For self-contained coding or research from a terminal, use `picky pickle-create <title> --instructions <brief> --cwd <workspace> --no-context`. `--notify-main on|off` and `--notify-macos on|off` set the new Pickle's two completion channels from section 8.9; a channel you omit takes the new-Pickle default in Settings, and neither option changes those defaults.

```bash
picky submit "summarize the current screen"
picky submit "any more samples?" --wait        # wait for the reply and print it
picky pickle-create "Research" --instructions "Compare the open tabs" --group "Research"
picky pickle-create "Login fix" --instructions "Fix the login bug" --worktree ~/Documents/product --branch fix/login --no-context
picky whoami --json                       # from a Picky-hosted session
picky pickle-rename --self "Research"     # from the current Pickle
picky pickle-rename <session-id> "Research"
picky pickle-list --json
picky pickle-list --archived --query sentry
picky pickle-list --limit 20                        # first page plus "# total=..." line
picky pickle-list --limit 20 --cursor <token>       # next page, same options
picky pickle-archive <session-id>
picky pickle-archive <session-id> --archive-mode stopThenArchive
picky pickle-unarchive <session-id>
picky pickle-notify <session-id>                    # show completion notifications
picky pickle-notify <session-id> --main off --macos on
picky pickle-steer <session-id> "focus on production impact"
picky pickle-followup <session-id> "then run it against staging"
picky pickle-followup latest "run the tests again" --wait   # wait for the answer and print it
picky pickle-followup "Release audit" "check the new PRs" --at 09:30
picky pickle-followup <session-id> --stdin < notes.md
picky pickle-abort <session-id>
picky pickle-show latest --messages                 # state, pending question, result, end of the conversation
picky pickle-answer <session-id> --request <id> yes  # answer the question it waits on
picky pickle-wait <session-id> --timeout 30m
picky pickle-model <session-id> --model <name> --thinking high
picky pickle-queue <session-id>                     # queued and scheduled messages
picky model-list
picky status                                        # what waits for you, on one screen
picky open meetings                                 # or settings/voice, pickle/latest, meeting/<id>, inbox/<id>
picky stop                                          # the main agent's Stop control
picky main-new                                      # New conversation
picky main-log --limit 10
picky usage
picky account-list
picky account-switch claude work@example.com
picky pickle-group-list
picky pickle-group-list --include-archived
picky pickle-group-create "Research" <session-id>...
picky pickle-group-add <group-id> <session-id>...
picky pickle-group-remove-members <group-id> <session-id>...
picky pickle-group-remove <group-id>                # keeps members active
picky pickle-group-delete <group-id> --archive-members --confirm
picky ptt press
picky ptt release
picky alarm-add "Leave work in 10 minutes" --at 18:20 --label leave
picky alarm-add "Take a break" --in 45m
picky alarm-list
picky alarm-cancel --label leave
picky alarm-snooze <alarm-id> 10m
picky calendar-list --from 2027-01-04 --to 2027-01-10
picky calendar-add "Dentist" --at "2027-01-05 14:00" --location "Smile Dental"
picky calendar-add "Vacation" --day 2027-01-07 --last-day 2027-01-08
picky calendar-edit <event-id> --at "2027-01-05 15:00"
picky calendar-delete <event-id> --yes
picky settings-list --json
picky settings-get hud.dockVisible
picky settings-set hud.dockVisible toggle --display <display-id>
picky settings-set mainAgent.model <provider>/<model-id>
picky feedback "The dock stopped updating after a Pickle finished" --attach ~/Desktop/dock.png
picky mcp-list
picky mcp-disable sentry
picky mcp-remove sentry --yes
picky memory-list --scope user --tier profile
picky memory-search "release steps" --project github-com-owner-repo --json
picky memory-show <memory-id>
picky memory-edit <memory-id> --tier note --yes
picky memory-edit <memory-id> --content-file - --yes < memory.md
picky memory-remove <memory-id> --yes
```

Commands exit with 0 on success, 1 when Picky answered with an error or the outcome is negative (a Pickle that failed, nothing to answer), 2 when Picky is not running, and 3 when it did not answer in time, so a script can tell a closed app from a failed command. When the command rejects a request before sending it to Picky, such as an invalid option value, a missing folder, or a branch that already exists, it exits with 64 or higher. `picky <command> --help` lists each command's options.

`picky pickle-create --group <name>` places the new Pickle in the named dock group, creating that group when needed. Names match ignoring case; if multiple groups share the same name, Picky uses the first matching group in dock order. `picky pickle-list` includes each grouped Pickle's exact group ID and name. `picky pickle-list --archived` shows Pickles hidden from the dock; add `--query <text>` to search by ID, title, cwd, status, summary, or final answer. `picky pickle-archive` archives a Pickle; while it still has background work, pass `--archive-mode continue` (leave the work running) or `--archive-mode stopThenArchive`, or the command fails with `archive_mode_required`. `picky pickle-unarchive` restores it while it remains inside Picky's archived-session retention window. `picky pickle-group-remove` removes only the group and keeps members active, while `picky pickle-group-delete --archive-members --confirm` removes the group and archives its members. `picky pickle-group-list --json` returns group IDs, names, colors, collapsed state, and member session IDs for external scripting. The collapsed field is the fallback for displays without a saved group state, not the state of any specific display. Both `picky pickle-list` and `picky pickle-group-list` hide archived Pickles by default for every caller and output format, including JSON. Pass `--include-archived` to include them.

`picky alarm-add "<message>"` sets an alarm with `--at <HH:MM>` (today, local time), `--at "YYYY-MM-DD HH:MM"`, `--at` with an ISO timestamp that includes a time zone offset, or `--in <duration>` such as `10m` or `1h30m`, at most 30 days ahead. A time that already passed today is an error rather than tomorrow, so a typo never sets an alarm half a day off. Asking the main agent "tell me when it's 6:20" sets the same kind of alarm. How a ringing or missed alarm looks and sounds is described in [7.6 Alarms](#76-alarms). `picky alarm-list` shows every alarm with its state (`scheduled`, `ringing`, `missed`), `picky alarm-cancel <alarm-id>` or `--label <name>` cancels or dismisses one, and `picky alarm-snooze <alarm-id> [duration]` rings it again later (default 5 minutes). `--json` returns `{ schemaVersion: 1, alarm, alarms }`, without `alarm` for `alarm-list`. Invalid times exit with code 64 and an unknown alarm with code 1.

`picky calendar-list`, `calendar-add`, `calendar-edit`, and `calendar-delete` work on the events kept in Picky itself, on this Mac, and need no Google connection; `picky meeting-calendar` lists the connected Google Calendar's. A timed event takes `--at` with `--end` or `--for` (an hour without either), an all-day one `--day` and `--last-day` (included). `calendar-edit` changes only what you pass: a new `--at` keeps the length, and an empty `--location` or `--notes` removes it. `calendar-delete` without `--yes` only prints the event it would delete. An end that is not after the start exits with code 64.

`picky pickle-create --worktree <repo>` creates a new git worktree of the repository and starts the Pickle in it, so the work happens on its own branch. The worktree goes to `~/.worktrees/<repository name>/<last segment of the branch>`; for example, `--worktree ~/Documents/product --branch fix/login` creates `~/.worktrees/product/login` on a new branch `fix/login`. Without `--branch`, the branch is named after the title (Latin letters and digits only, or `pickle-<date>-<time>` when the title has none). Without `--base`, Picky fetches origin's default branch and starts from it, or from the repository's current commit when there is no origin, origin's default branch is unknown, or the fetch fails. Passing a worktree of the repository files the new one under the main repository's name. An existing branch or folder is an error, `--worktree` cannot be combined with `--cwd` or `--empty`, and if Picky refuses the Pickle or can't be reached, the new worktree and branch are removed again; when it is unknown whether the Pickle was created (a timeout, a dropped connection), the worktree is kept and its path is named in the error. The Picky main agent has the same option in its `pickle_delegation` tool; when it asks whether to hand work to a Pickle, the worktree is created only after you choose the Pickle.

`picky submit --wait` keeps the connection open until the main agent's reply arrives and prints it; without it the command returns as soon as the request is accepted. `--no-context` sends the text without capturing the screen. `picky pickle-followup <session-id> "<text>"` queues a follow-up for a Pickle, where `pickle-steer` directs the work in progress; an archived Pickle must be restored first. `picky pickle-create --empty` creates a blank Pickle with no title or instructions: it runs nothing and waits for its first message, like **New Pickle** in the dock, so it cannot be combined with `--wait`. Long text does not have to fit on the command line: `picky submit --stdin`, `picky pickle-followup <pickle> --stdin`, and `picky pickle-steer <pickle> --stdin` read the message from standard input, and `picky pickle-create` takes `--instructions-file <path>` or `--instructions -` (standard input).

`picky feedback "<message>"` sends a report the same way as the feedback dialog ([2.8](#28-sidebar-controls)): `--category bug|idea|other` (default `bug`), `--diagnostics off|logs|full` (default `logs`), `--attach <path>` up to 5 times, and `--stdin` to read the text from standard input. Picky stores it and sends it in the background; its status and text show in the dialog's **Sent feedback** tab.

`picky mcp-add <name> '<config-json>'` adds an MCP server ([2.5](#25-integrations)); `--scope main` limits it to the main agent, and the default `all` includes Pickles. `picky mcp-list` lists your MCP servers with their connection state, scope, and tool count. `picky mcp-disable <name>` and `picky mcp-enable <name>` turn a server off or on, `picky mcp-scope <name> all|main` changes who may use it, `picky mcp-login <name>` opens the server's sign-in page in the browser and waits up to 5 minutes for you to finish (`picky mcp-logout <name>` signs out), and `picky mcp-remove <name> --yes` removes it; without `--yes` it removes nothing and says what it would remove, or that there is no server by that name. These edit the shared `mcp.json`, the same as the Hub's switches and menus.

`picky memory-list`, `memory-search <query>`, and `memory-show <id>` read the memories on the Hub's Memory page ([2.6](#26-memory)), so other agents and scripts can use them too. The list and the search take `--scope user|project`, `--project <id>` (the project id the list prints, such as `github-com-owner-repo`), `--tier profile|log|note` (**Core**, **Log**, **Note** on the page), and `--topic <topic>`; the search ranks results the way Picky's agents see them. Without filters, both cover the shared memories and those of every project, while an agent's own recall sees only the shared ones and its own project's; pass `--project` for one project's memories. A memory file that could not be read is named in the output (`readErrors` in JSON). `picky memory-edit <id>` changes only what you pass: `--title`, `--content` or `--content-file <path>` (`-` for standard input), `--topic`, `--tier`. A memory's id is made from its topic, title, and content, so an edit usually gives it a new id; the command prints the previous and the new one. `picky memory-remove <id>` deletes one and cannot be undone. Without `--yes`, both change nothing and show what they would do; agents should pass `--yes` only when you asked for the edit or deletion. `--json` returns `{ schemaVersion: 1, memories, ... }` for the list and the search, `memory` for one, and for a change `memoryId` with `edited` or `removed`, plus `previousMemoryId` after an edit. A refused change exits with code 1 and `errorCode` `notFound`, `duplicateTitle`, `invalid`, or `busy`. These commands do not count as a conversation reading the memory, and memories saved for a single conversation are not included. There is no command to add a memory.

`picky pickle-create --wait` keeps the terminal connection open until the Pickle completes, fails, or is cancelled, then prints its final answer. A `blocked` or `waiting_for_input` state does not finish the wait; answer the Pickle in Picky or with `picky pickle-answer` so it can continue. `--wait` has no time limit, for `picky submit --wait` as well; if Picky's background work stops first, the command exits with code 2. Quitting Picky stops it only when **Keep running after quitting** (Settings → General, on by default in installed release builds) is off. While Picky is quit and its work keeps running, `picky submit` and `picky pickle-create` work too and attach no screen context, since there is no screen to describe; `picky open`, `picky ptt`, `picky device`, `picky feedback`, app settings, and starting a meeting recording answer at once that they need Picky to be open.

`picky pickle-list --json` is the safe automation format. It returns `{ type: "pickleList", schemaVersion: 1, sessions: [...], total, nextCursor }`. Every session contains only `id`, `title`, `status`, `createdAt`, `updatedAt`, normalized `archived`, and compact `artifacts`; `cwd`, `archivedAt`, and `dockGroup` appear when available. Artifacts contain `id`, `kind`, `title`, optional `url`, and `updatedAt`. Dock groups contain `id`, `name`, `color`, and `collapsed`. Session messages, logs, tool previews, final answers, other local paths, queue text, changed files, and artifact paths are deliberately excluded.

Scripts that need session details omitted above can use `picky pickle-list --raw-json`, which prints each listed Pickle's session record and may expose sensitive session details. It cannot be combined with `--json`. Messages and activity history are never included: `messages` is empty with `messageJournalAvailable: false`, `tools`, `logs`, and `subagentRuns` are empty, and `asyncTasks` and `completionTickets` are absent. Archive selection, query filtering, paging, `total`, `nextCursor`, and dock-group enrichment are identical in both JSON modes.

`picky pickle-list` pages with `--limit <count>` and `--cursor <token>`. The first page keeps Picky's recent-activity order, so a running Pickle stays near the top. Later pages continue through the remaining Pickles by creation time, newest first, and skip the ones already shown. `total` is the number of Pickles that match the archive scope and `--query` when the command runs, across all pages: non-archived Pickles by default, only archived ones with `--archived`, and both with `--include-archived`. `nextCursor` is `null` on the last page. Otherwise pass it back with `--cursor` and the same archive and query options; a cursor from different options exits with code 64. Paging returns each Pickle that remains in the list throughout the walk exactly once, even while running Pickles update. A Pickle created or restored during the walk can fall before the cursor and is not returned; start again to include it. Each page fetches the whole list from Picky again, so walk every page only when you need the complete list. Text output adds one final `# total=N scope=... showing=A-B; next: ...` line when `--limit` or `--cursor` is given, and always for the main agent. The main agent receives at most 20 rows per page (10 by default) and cannot use JSON modes, so it reads the count from that line and follows the cursor to list everything.

`picky pickle-notify <session-id>` prints one Pickle's two completion channels from section 8.9: `main` (report completion to the main agent) and `macos` (macOS notification). Pass `--main on|off` and/or `--macos on|off` to change them; an omitted channel keeps its value, and a value that already matches is not sent again. The change appears in the HUD, just like the composer and conversation-menu toggles. It never changes the new-Pickle defaults in Settings. Any caller may use it, including archived Pickles; the main agent itself has no notification settings. `--json` returns `{ schemaVersion: 1, id, notifications: { main, macos }, changed }`. Invalid values exit with code 64 and an unknown session with code 1.

`picky pr-auto-manage <pickle>` prints the pull requests a Pickle watches with the **Manage this PR automatically** switch, the response style, the note, and whether auto-management is paused ([PR badge and popover](#pr-badge-and-popover)). `on` or `off` flips the switch the same way the popover does: `on` also ends a pause and hands over what already stands on the PR at once. `--style <id or name>` picks the response style (`ask`, `act`, `actAndMerge`, or one of your own; an unknown name lists the styles), and `--note "<text>"` sets **Add for this PR only** (`""` removes it); either one without `on` or `off` keeps the switch as it is. When the Pickle watches several PRs, `--pr <url | owner/name#N | #N>` names one; without it, or when the Pickle watches none, the command changes nothing and says why. Inside a Pickle, `--self` stands for that Pickle, so you can ask a Pickle to turn auto-management on for its own PR. `--json` returns `{ schemaVersion: 1, sessionId, watching, pullRequests, changed }`.

#### Reading, answering, and waiting for a Pickle

Wherever a command takes a Pickle (`<pickle>` in its help), you can give its session id, `latest` (the Pickle that is not archived and was created last, so it stays the same while Pickles run; when that is the Pickle the command runs in, the command fails instead of picking another), or its title: an exact match ignoring case, otherwise a title that contains what you typed. For `latest` or a title, the command first writes which Pickle it named to standard error, such as `picky: latest is <id> (<title>)`. If several Pickles match, the command lists them as `<id>` and title and changes nothing; an archived Pickle is found by its id only, and `picky pickle-list --archived` lists those ids.

`picky pickle-show <pickle>` prints one Pickle: its id, status, and title, its folder and dock group, when it was created and last active, the model and thinking level it runs with, the question it waits on with how to answer it, its to-do progress, what is queued or scheduled, changed files, artifacts, its last summary, and its final answer in full. `--messages [count]` adds the end of the conversation (the last 20 messages, or `count` up to 200: what you and the Pickle said, its questions, and its errors, without tool activity). `--json` returns `{ schemaVersion: 1, pickle }` with the same facts. The main agent uses the same command to answer "what did that Pickle say?"; for it the final answer is cut at 6,000 characters.

`picky pickle-answer <pickle> <answer>` answers the question a Pickle waits on, so you do not have to open its card: `yes` or `no` for a confirmation, an option's text or number for a choice, the text for an input. A form with several questions takes one `--question <key>=<value>` per question (repeat the key for several check boxes); `picky pickle-show` prints the keys and options. An answer that does not fit prints the question again and exits with 64. `--request <id>` answers only if that question is still the one pending, so an answer you wrote for one question never goes to a question the Pickle asked since; the answer command `picky pickle-show` prints includes it. `--cancel` dismisses the question. Approvals Picky itself asks for, such as a Vault use or a Gmail action, are answered in Picky (on the Pickle's card or your phone), never through this command, and a Pickle cannot answer its own question; neither can a process it started, such as a subagent.

`picky pickle-wait <pickle>` waits until the Pickle is completed, failed, or cancelled, then prints `<id>` and its status followed by its final answer. A Pickle that waits for an answer has not finished, so the wait continues; when it waits for an answer, or for input with nothing to do, the command says so on standard error before it waits. A Pickle deleted while it is waited on ends the wait with an error (exit code 1). It exits with 0 when the Pickle completed and 1 when it failed or was cancelled; `--timeout <duration>` (`30m`, `1h`) gives up with exit code 3. `picky pickle-followup <pickle> "<text>" --wait` sends the follow-up and waits the same way.

`picky pickle-followup <pickle> "<text>" --at <time>` (or `--in <duration>`) schedules the message instead of sending it now, the same as **Send when** in the composer ([8.3](#83-composer-behavior)); times are written as for alarms, and scheduling needs the delayed action plugin (Hub → Plugins → Extensions). `picky pickle-queue <pickle>` lists what waits for a Pickle, one line each with its kind (`steer`, `followUp`, `scheduled`), id, time, and text. `--cancel <item-id>` removes a queued message or cancels a scheduled one, `--send-now <item-id>` sends a scheduled message at once or moves a queued follow-up ahead so the Pickle takes it at its next step, and `--clear` removes every queued message and leaves scheduled ones.

`picky pickle-model <pickle>` prints the model, thinking level, and fast mode a Pickle runs with, and the choices. `--model <name>`, `--thinking <level>`, and `--fast on|off` change them from the Pickle's next request, like the controls under its composer; the main agent cannot change fast mode, because it costs more. `picky model-list` lists the model names the model settings take; a Pickle takes the models enabled in Picky's settings, which `picky pickle-model <pickle>` prints, and a name outside them is refused with that list. `picky pickle-create <title> --instructions <text> --model <name> --thinking <level>` starts a Pickle on a chosen model: Picky creates it blank, names it, sets the model and thinking level, and sends the instructions as its first message, without desktop context. If a step after the creation fails, the error names the Pickle and the step, says whether the instructions were sent, and gives the commands that finish the job without creating another Pickle.

#### Status, windows, and the main conversation

`picky status` shows on one screen what waits for you: Picky's version and how long it has run; whether the main agent is working, the question it waits on, and how many of its tasks run; how many Pickles run, wait for an answer, are unread, or failed, followed by up to ten that need you (those asking something first, then failed ones you have not seen, then other unread ones); new inbox items; ringing or missed alarms and the next one; a meeting that records now and the next planned one. A part Picky cannot answer is shown as unavailable instead of failing the command. `--json` returns the same as `{ schemaVersion: 1, picky, main, pickles, inbox, alarms, meetings, unavailable }`.

`picky open [target]` brings a Picky window forward: the Hub with no target, a Hub page (`picky open meetings`), a settings section (`settings/voice`), a Pickle's conversation card (`pickle/<pickle>`), a meeting (`meeting/<id>`, with `?t=mm:ss` for a moment of its recording), an inbox item (`inbox/<id>`), or any `picky://` link copied from Picky. An archived Pickle is not restored: restore it with `picky pickle-unarchive` first. A request that began on your phone does not change what the Mac shows, so `picky open` run by Picky or a Pickle during such a turn is refused, and so is `picky mcp-login`, which opens a sign-in page on the Mac. A process a Pickle started, such as a subagent, counts as that Pickle here; when Picky cannot tell where its turn began, nothing is opened.

`picky stop` is the main agent's **Stop** control ([5.1](#51-main-agent-activity-questions-and-cancellation)): it stops the turn in progress and Picky's speech, and a hand-off to a Pickle that has not gone out yet. A Pickle that is already working keeps going; stop one with `picky pickle-abort`. `picky main-new` starts a new main conversation, the same as **New conversation** in Hub, and `picky main-log [--limit <count>]` prints the end of the main conversation. When the Picky app is not connected, `stop` and `main-new` still stop or reset the main agent in the daemon, and say so; `open` needs the app. The main agent itself cannot run these three.

`picky usage` prints what is left of each subscription's session and weekly limits with their reset times, the per-model limits, and what the other stored accounts have left ([2.2](#22-plan-limits)); `--refresh` asks the providers again. `picky account-list` lists the stored Claude, ChatGPT, and Google AI Ultra sign-ins and marks the one in use, and `picky account-switch <provider> <account>` (provider `claude`, `chatgpt`, or `gemini`) chooses the account Picky uses everywhere, by its id, name, or email. As in Settings, nothing restarts: conversations in progress use it from their next request. Adding an account or signing in again stays in **Settings → Accounts and agents**.

#### Caller identity and Pickle names

`picky whoami --json` returns `{ schemaVersion: 1, kind, id, name, status, cwd, createdAt, group }`, plus `remote: true` when the current turn started from a phone. The kind is `picky` or `pickle`; `group` is `{ id, name }` or `null`. The main agent has no Pickle creation date, so its `createdAt` is `null`. Conversation messages, tool output, and caller-binding values are excluded.

Identity comes from the current Picky-hosted `bash` execution, in the foreground or as a background job (`bash_async` too, where the main agent has it installed). An ordinary terminal or subagent cannot claim the parent session with `--from-main`. Missing, inherited, or expired caller context produces an error instead of falling back to the selected Pickle. `/new`, or any other switch to a new Pi session, invalidates the old context. `whoami` does not start or resume an agent.

`picky pickle-rename <session-id> "<name>"` works from an ordinary terminal. Inside a Pickle, `picky pickle-rename --self "<name>"` uses the validated caller instead; do not combine `--self` with an ID. The main agent cannot rename itself. Add `--json` for `{ schemaVersion: 1, id, name, revision }` containing the saved result.

Names are trimmed, limited to 200 Unicode code points, and cannot contain line breaks or control characters. Duplicate names are allowed. Renaming preserves work, unanswered questions, queued inputs, and archive state. It changes Picky's display name, not the Pi session file. A user-assigned name takes precedence over automatic naming (**Pickle names**) until `/new` resets the Pickle. The title editor and `/name` in a Pickle conversation use this same metadata-only operation.

An archived or detached Pickle can be renamed without resuming it. A connection failure after saving leaves the result unconfirmed; check `picky pickle-list --include-archived` before retrying. The CLI does not retry a rename automatically.

#### CLI settings control

`picky settings-list`, `picky settings-get <key>`, and `picky settings-set <key> <value>` read and change an allowlisted set of Picky settings while Picky is running. The keys marked **app** belong to the Picky app and fail with a clear error while it is not connected; the others are kept by the daemon. The current keys are:

| Key | Type | Notes |
| --- | --- | --- |
| `hud.dockVisible` | bool, `toggle`, app | Optional `--display <id>` targets one display; without it, all displays change together. A display ID that is not currently connected is stored as an offline override and takes effect when that display returns. |
| `hud.dockSizePreset` | enum, app | `s`, `m`, `l`. Default for displays without a saved size. Resizing a dock directly saves a display-specific size that this default does not overwrite. |
| `cursor.visible` | bool, `toggle`, app | Shows or hides the Picky cursor. |
| `appearance` | enum, `toggle`, app | `light` or `dark`: the same setting as **Settings → General → Appearance**. Every Picky window follows at once. A [theme](#themes) shows its light colors in light appearance and its dark colors in dark. |
| `ui.theme` | theme object, or `default`, app | The colors Picky draws with. Use the `picky ui-theme-*` commands below; `picky settings-set ui.theme default` returns Picky's own look. |
| `mainAgent.model` | string pattern | Applied to the running main session; the CLI reports `saved but not applied: <reason>` if that session cannot switch to it. |
| `mainAgent.thinkingLevel` | enum | Same applied/pending semantics as the model key. |
| `mainAgent.fastMode` | bool, `toggle` | Provider fast mode for the main agent: faster replies at a higher price, supported models only. Because it costs more, only you can change it; the main agent cannot. |
| `pickleAgent.model` | string pattern | Affects newly created Pickles only. |
| `pickleAgent.thinkingLevel` | enum | Affects newly created Pickles only. |
| `pickleAgent.autoName` | bool, `toggle` | Whether Picky names a new Pickle from its first message: the **Pickle names** setting in **Settings → Accounts and agents → Models**. |
| `pickleAgent.autoNameModel` | string pattern | The model that names Pickles. Empty follows the fast Task model. |
| `pickleAgent.autoRoute` | bool, `toggle` | Whether Picky decides how a plain send to a working Pickle is delivered: the **Auto delivery** plugin, off by default ([8.4](#84-steer-vs-follow-up)). |
| `pickleAgent.autoRouteModel` | string pattern | The model that makes that decision: **Message auto delivery** in **Hub → Settings → Accounts and agents → Models**. Empty follows the fast Task model. |
| `pickleAgent.defaultCwd` | string (path) | The folder a new Pickle starts in when nothing else picks one. An absolute path to an existing folder; anything else is refused. |
| `notifications.newPicklesNotifyMainOnCompletion` | bool, `toggle` | New-Pickle default for reporting completion to the main agent. Pickles that already exist keep their own setting (`picky pickle-notify`). |
| `notifications.newPicklesNotifyMacOSOnCompletion` | bool, `toggle` | New-Pickle default for macOS completion notifications. |
| `memory.cleanupModel`, `meetingNotes.model`, `virtualMeeting.model` | string pattern | The model of memory cleanup, meeting notes, and virtual meetings. Empty follows the balanced Task model for memory cleanup and the fast one for the other two. |
| `voice.ttsEnabled` | bool, `toggle`, app | Whether Picky reads its replies aloud. |
| `voice.ttsSkipWhileMuted` | bool, `toggle`, app | Skip reading aloud while the Mac's sound is muted. |
| `notifications.notifyOnFailed`, `notifications.notifyOnWaitingForInput` | bool, `toggle`, app | macOS notifications when a Pickle fails, and when one waits for an answer. |
| `language` | enum, app | `system`, `en`, or `ko`. Picky's windows change at once. |
| `screenContext.scope` | enum, app | `allScreens` or `focusedScreen`: which screens a voice or Quick Input request captures. |
| `screenContext.screenshotQuality` | enum, app | `standard` (1280 px), `onePointFive` (1920 px), or `double` (2560 px). |
| `screenContext.attachScreenshotsOnlyWhenInked` | bool, `toggle`, app | Attach screenshots only when you drew on the screen for the request. |
| `text.size` | enum, app | `90`, `100`, `110`, `120`, or `130` percent: the **App text size** setting. |

`settings-list` prints each key with its current value; `--json` returns the full catalog, with each key's type and allowed values, for scripting. `settings-set` responses distinguish `persisted` (saved) from `applied` (live in the running Picky). API keys and other sensitive fields are intentionally not exposed through the CLI.

The Picky main agent can also run these commands itself: asking Picky to "hide the dock", "stop reading your replies aloud", "make the text bigger", or "switch the model" changes the setting through the same allowlist. The agent is instructed to change settings only when you explicitly ask.

#### Themes

Ask Picky, or a Pickle, to change Picky's colors or icons ("give Picky a warm paper look", "make the pointer mascot a cat"). It writes a theme and applies it with the commands below. Every open Picky window repaints at once; Picky is not restarted, and the theme is still there after the next launch. Parts such as the message field, your own message bubble, code blocks, dock rows, and Hub cards have colors of their own that follow the general ones until a theme sets them, so a theme can restyle one part alone. A theme keeps light colors in its light values and dark colors in its dark values; for a dark look Picky switches to dark appearance (`picky settings-set appearance dark`). To undo it, ask for Picky's own look, or open **Settings → General**: a **Theme** row with **Reset to Picky's Look** is there while a theme is applied.

```bash
picky ui-theme-tokens                 # colors and image slots, with where they show
picky ui-theme-tokens --group hub
picky ui-theme-show                   # the theme in use, or Picky's own look
picky ui-theme-apply ./paper.json     # check, save, and repaint; "-" reads the theme from standard input
picky ui-theme-reset                  # back to Picky's own look
```

A theme is a JSON object. Colors it leaves out keep Picky's own values:

```json
{
  "name": "Paper",
  "colors": {
    "accent": "#B45309",
    "surface1": { "light": "#FDF6E3", "dark": "#1F1B16" }
  }
}
```

- A color is `#RRGGBB` or `#RRGGBBAA`. One value is used in light and dark appearance; `light` and `dark` give each its own.
- Names without a prefix color the dock, conversations, popovers, and the review window; `composer.`, `bubble.`, `codeBlock.`, `dock.`, `card.`, and `status.` names color one part of them. `hub.` names color the Hub, `groupAccent.` the dock group colors, and `syntax.` the code colors of the review window.
- Picky refuses a theme as a whole when it has an unknown name, a malformed color, an image it cannot use, a background too dark for light appearance or too bright for dark, or text that cannot be read on a surface of its window (a contrast under 3; under 2 for labels on fills and quiet text), and names every problem. Every text color is checked against every surface, including the selected answer of a question, dialogs, and a see-through dock shell over a desktop of any brightness, so a theme cannot hide what an approval says. A theme that is readable but under the recommended contrast is applied, and the answer lists those pairs and any status colors that now look alike.
- Colors and named image slots change. Fonts, sizes, spacing, and layout stay as they are. The terminal view, the cursor mascot's status colors, the pointer label, the guide pill, and the phone web app keep their own colors. Quick Input, the reply bubble and activity card beside the cursor, and the Stop pill use the theme's surface and text colors.

Add `images` to replace the pointer mascot, Pickle icons, or brand marks:

```json
{
  "name": "Cat",
  "images": {
    "cursor.normal": "./cat.svg",
    "pickle": { "file": "./pickle.png", "rendering": "original" },
    "logo.menuBar": { "symbol": "pawprint.fill" }
  }
}
```

Picky can create an SVG for you. A file is a PNG, JPEG, HEIC, TIFF, GIF, or SVG of at most 4 MB and 4096 pixels on a side. Relative paths start at the theme file's folder (the working directory for standard input); `~/` starts at your home folder. Picky draws each file once into its own small copy, so the original files need not stay there and an animated image shows its first frame. An SVG may only use its own elements: Picky refuses one with a DOCTYPE, a script, an event attribute, or a link or `url()` to anything but an `#id` inside the same file.

`template` is the default rendering mode and uses Picky's existing tint; `original` keeps the image's colors. The menu bar icon only accepts `template`. Glow and pulse layers keep their tinted silhouettes even for an original-color image.

The four cursor expressions fall back to the theme's `cursor.normal`; waiting, blocked, and failed Pickle icons fall back to its `pickle`. If neither is set, Picky uses its bundled image. `logo.hub` and `logo.hubSymbol` replace the Hub marks. `picky ui-theme-tokens` lists all 12 slots. An unknown slot, invalid symbol, or unreadable file refuses the whole theme. Applying another theme or resetting removes imported files no longer used.

## 14. Common workflows

### 14.1 Ask about the current screen by voice

1. Open the app/page you care about.
2. Hold Push to Talk.
3. Speak your request.
4. Optionally draw a mark on the relevant region.
5. Release the shortcut.
6. Picky sends the transcript and screen context to the main agent.

### 14.2 Ask about the current screen by text

1. Trigger Quick Input.
2. Type your request.
3. Optionally mark the screen.
4. Press Return.
5. Picky sends the text and screen context to the main agent.

### 14.3 Continue a Pickle

1. Click the Pickle in the HUD dock.
2. Read the latest messages.
3. Type a steer or follow-up in the composer.
4. Press Return, or Option + Return for follow-up where supported.

### 14.4 Send next screen context to a specific Pickle

1. Open the Pickle card, or right-click / Control-click the Pickle in the dock.
2. Click the input-target badge, press `Cmd + K`, or choose **Send Next Input to This Pickle**.
3. Trigger Push to Talk or Quick Input.
4. Send the request.
5. Picky routes that input directly to the Pickle and clears the target.

To continue a longer conversation through voice or Quick Input, right-click / Control-click the Pickle in the dock and choose **Pin Input to This Pickle**. It remains the input target until you choose **Unpin Input**, click the input-target badge again, or pin another Pickle.

### 14.5 Inspect or resume in terminal

1. Open the Pickle card.
2. Pick the surface that fits the task:
   - Card menu → **Copy resume command**, then paste it into your own terminal to continue the same Pi session (needs the `pi` command, see [11](#11-resume-a-pi-session-in-your-own-terminal)). Afterwards, card menu → **Sync from Pi session** imports what you did back into the HUD card.
   - `Cmd + E` toggles the **Local Terminal** panel below the card composer. It opens directly to a terminal in the Pickle cwd and is **not** the Pi session; use it for ad-hoc commands. Closing it does not affect the Pi session or trigger any sync.

### 14.6 Clean up finished Pickles

1. Click the archive button that appears when you rest the pointer on a dock row, right-click → **Archive**, or use the card menu → **Archive**.
2. If it was accidental, click **Undo** in the archive toast.
3. After the toast disappears, open **Hub → Settings → Pickles and workspace → Archived Pickles** to restore (or permanently delete) an archived Pickle. Picky also restores archived Pickles when you ask the main agent (e.g. "되살려", "bring back that pickle").

### 14.7 Customize Picky's persona or routing rules

You can customize Picky in two complementary ways:

**By talking to Picky** (no editor required):

1. Send a persistent instruction to Picky, for example, "from now on, start Pickles for my shop project in `~/Projects/shop`."
2. Picky follows it for the current turn and edits `AGENTS.md` to record the rule, as the default `AGENTS.md` tells it to. Pickle-specific guidance lands under `## Pickle execution`; other persistent rules land under the most relevant section.
3. Picky tells you which section was changed. A conversation started after **New conversation** or a Picky restart loads the updated rules.

One-off facts ("my OpenAI key lives at `~/.config/foo`") go to Picky's memory ([2.6](#26-memory)) instead, so they stay out of the persona file.

**By hand-editing the file** (full control):

1. Choose **Open AGENTS.md** in **Hub → Settings → Accounts and agents → Main agent**, or open `~/Library/Application Support/Picky/Workspace/AGENTS.md` in any editor.
2. Edit the persona, rules for specific kinds of work, or any other instructions.
3. Save. The changes apply after you choose **New conversation** in **Hub → Conversation** or restart Picky.

To experiment without touching the default, point **Hub → Settings → Accounts and agents → Main agent → Main agent working folder** at a fresh folder containing its own `AGENTS.md` and switch back when you're done.

### 14.8 Resume the main agent session in a real Pi terminal

1. Open **Hub → Conversation**.
2. Open the **…** menu, choose **Copy resume command**, and paste the `cd … && pi --session …` command into your own shell (needs the `pi` command, see [11](#11-resume-a-pi-session-in-your-own-terminal)).
3. Work directly in the Pi TUI. What you do there does not appear in **Conversation**.

### 14.9 Get told something at a time

1. Ask Picky by voice or Quick Input, for example "tell me to leave at 6:20" or "remind me to stretch in 45 minutes".
2. Picky replies with the time it set.
3. At that time the message appears in the dock (or in a card at the top right when every dock is hidden or minimized) with a sound. Choose **OK** to dismiss it or **Snooze 5 min** to hear it again later.
4. To check or cancel alarms, ask Picky ("what alarms do I have?", "cancel the leave alarm") or run `picky alarm-list` and `picky alarm-cancel`.

When there is something to keep and act on later, such as what to do after a release, ask for an inbox item instead ([2.9](#29-inbox)).

### 14.10 When something goes wrong

Where to look first when Picky does not do what you expect:

| What you see | What to do |
| --- | --- |
| A shortcut does nothing, or a request stops before sending | A permission is missing. **Hub → Settings → Notifications, permissions, and privacy → Permissions** shows which one, with a button to the matching System Settings pane ([13.7](#137-screen-overlays-notifications-and-privacy)). If you allowed Screen Recording and nothing changed, reopen Picky. |
| The Dashboard says the local Picky service could not start or keeps quitting | Use **Try again** on the card. If another app is using Picky's port, quit that app first. **Show logs** opens the service logs, and **Report a problem** opens the feedback form, whose diagnostics include them. If it says **Some Picky files are missing**, use **Open download page** and reinstall Picky. |
| A Pickle's error bubble | **Continue** resumes the same conversation; **Retry** appears when the request never reached the model; **Sign in again** appears when the account's sign-in expired; **Connect account** appears when no AI account is signed in ([8.3](#83-composer-behavior)). |
| **Waiting for internet** under a reply | The Mac is offline. The request continues by itself when the connection returns ([8.11](#811-background-work)). |
| **Working folder not found** on a Pickle | Pick another folder or recreate the folder to keep the conversation going ([8](#8-pickle-conversation-card)). |
| A scheduled job in red on the Calendar | Open its day for the folder, the check, and the latest error, then **Recreate folder and resume** or **Ask Picky why** ([2.1](#21-sidebar-pages)). |
| A service card reads **Reconnect needed**, or an MCP server shows an error | Sign in again from **Integrations**; **Details** on a server row shows the original message ([2.5](#25-integrations)). |
| The phone cannot connect | Picky must be running and the Mac awake. A phone that has not paired yet shows **Can't reach your Mac** with what to check and keeps trying; it moves on to pairing once the Mac answers. On a Tailscale address, Tailscale must be on in the phone, and in iOS Safari or the Home Screen app turn off iCloud Private Relay and **Limit IP Address Tracking** (Wi-Fi) if Safari cannot find the Mac. A temporary Cloudflare address changes when the tunnel reopens, so pair again from the new address ([15.1](#151-turn-it-on)). |
| Plan limits show **No data** | The provider's answer had no value for that limit, for example Session on a plan with only a weekly window. If a card says **Couldn't load limits. Try refreshing.** instead, choose **Refresh** to try again; your subscription itself is unaffected ([2.2](#22-plan-limits)). |

If none of these fits, send feedback from the bug button at the bottom of the Hub sidebar with diagnostics included ([2.8](#28-sidebar-controls)). Picky masks the keys, tokens, and passwords it recognizes in the diagnostics before sending.

## 15. Web access: this Mac's browser and your phone

Web access opens Picky as a web app: in a browser on this Mac, where a wide window shows the Pickle list beside the conversation, and on your phone, where you can check on Pickles and the Picky conversation, answer their questions, and send instructions while you are away. The phone adds the app to its Home Screen and reaches the Mac over a path you set up yourself (your Tailscale tailnet or your Cloudflare Tunnel); Picky runs no server of its own.

The Hub page for this is **Remote access** (called **Web access** before December 2026). Its **Web** part is this section; its **Messengers** part, which works without any of the network setup below, is [15.6](#156-telegram).

The web app is off until you turn it on. A paired device can do what the HUD can do on this Mac, including running shell commands, so pair only devices you own and revoke the ones you stop using.

### 15.1 Turn it on

1. Open **Remote access** in the Hub sidebar and, under **Web**, turn on **Use the web app**. Picky starts a small server on `127.0.0.1:17640`. It listens only on this Mac; **From other devices** below carries a phone's traffic to it.
2. Under **This Mac**, press **Open in browser** to open Picky in your default browser. A browser opening it this way for the first time is paired without a code and listed as **This Mac** under paired devices. Another browser can open the address shown there and pair with a code from **Connect a device**.
3. Under **From other devices**, choose how a phone reaches the Mac:
   - **Off**: only browsers on this Mac can open Picky.
   - **Tailscale Serve**: install Tailscale on the Mac and the phone and sign in to the same tailnet. Press **Turn Serve on**. The address is `https://<this Mac's MagicDNS name>`. Serve needs HTTPS certificates enabled for the tailnet; if they are off, the Tailscale CLI prints a link to the admin console, and the settings page shows that message. If you cannot enable them (for example on a company tailnet you do not administer), use Cloudflare Tunnel instead.
   - **Cloudflare Tunnel**, with one of two addresses:
     - **Temporary address**: Picky runs `cloudflared` (install it with `brew install cloudflared`) and shows the `https://<words>.trycloudflare.com` address it gets. No Cloudflare account is needed. The address changes whenever the tunnel opens again, including every time Picky (or its background work) restarts. A Home Screen app and its notifications belong to one address, so after a change pair the phone again, add the Home Screen app again from the new address, and turn notifications back on; the page says so when it happens. Cloudflare offers these tunnels for testing, without an uptime guarantee.
     - **My domain**: run your own named tunnel with a hostname on your domain that points at `http://127.0.0.1:17640`, then paste its https address. It does not change.
4. The status line shows the address your phone uses, or that only this Mac can open it. It also says what went wrong: when another app uses port 17640, quit that app and choose **Restart**; when the access server stops, Picky restarts it and offers **Restart**; a temporary tunnel that could not open is retried.

The Mac has to be awake for the phone to connect. When Picky keeps running in the background (**Keep running after quitting** in Settings, on by default in installed builds), remote access stays open after you quit Picky: Pickles and your conversation with Picky keep working from the phone and Telegram, without your Mac's screen, while dictation, voice messages, and pairing wait until you open Picky again. To close remote access too, turn it off on this page or choose **Quit and Stop Background Work**. Without background running, Picky has to be open. **Prevent sleep** keeps the Mac from idle sleep while remote access runs (the web app or a messenger); closing the lid still puts it to sleep.

### 15.2 Connect a phone

1. Press **Connect a device**. A QR code and an 8-character pairing code (`XXXX-XXXX`) appear. The code works once and expires after 5 minutes; five wrong attempts end it.
2. On the phone, open the address in Safari, tap Share, choose **Add to Home Screen**, and open Picky from the Home Screen.
3. Inside that app, scan the QR code with **Scan QR** or type the code.
4. The phone shows **Confirm on your Mac** and a two-digit number. In the same sheet the Mac asks **Connect this device?** with the device's name, browser, entrance and address, and the same number. Check that the numbers match and press **Connect**; **Decline** if it is not your device. Return does not connect. The request waits up to 5 minutes; after a decline or no answer the sheet shows a new code right away and the phone asks for it. If the Hub is not in front when a device asks, the Dock icon bounces once and, if Picky may show notifications, a notification names the device; clicking it opens **Remote access**. An older Picky gateway pairs without this step.

**Connect on trusted networks without confirming** (off by default) skips step 4 for a device on your Tailscale network (including devices of people you share this Mac with through Tailscale) and for this Mac's own browsers: the pairing code alone connects them. Leave it off on a tailnet you share with others, such as a work one, or if you share this Mac. Turning it off applies from the next pairing. A device coming through Cloudflare is always confirmed on the Mac, so the switch is off with that entrance.

Pair inside the Home Screen app, not in Safari: iOS keeps the Home Screen app's login separate from Safari, so a pairing made in Safari does not carry over. After repeated wrong codes from the same address, pairing is blocked for up to 15 minutes; the phone shows how many minutes are left. A new code on the Mac (**Connect a device**, or **Create a new code** after a code ends) lifts the block right away.

### 15.3 Using it on the phone

- **Room list**: Picky (the main conversation) stays at the top, then Pickles in the same order as the Mac dock, so a reply never moves a row. Times read as just now, minutes ago, or hours ago, then **Yesterday**, a weekday, and a date. Dock groups appear as sections; tap a group header to collapse or expand it. The phone remembers which groups you collapsed, and collapsing one never changes the Mac dock. Archived Pickles sit at the bottom, and reading a room clears its unread mark on both the phone and Mac dock. Archiving from a room returns to the list after the Mac confirms. **New Pickle** creates one in a pinned, frequent (up to three), or recent folder. **Search Pickles** filters the list by title, summary, or folder and also finds archived Pickles; the **Needs answer** chip shows only rooms waiting for you. A Pickle room opens where you stopped reading. Inside a room, the back button counts unread rooms, and when another room starts waiting for an answer a notice with **Open** shows at the top for a few seconds.
- **Wide windows**: from 768 points wide (a browser on the Mac, an iPad), the room list stays on the left and the open room fills the right side; the room list never opens a room on its own. Option+Up and Option+Down open the previous or next room in the list, and the browser's back button returns to the room before. From 1200 points the Pickle work panel or a file preview opens as a third column instead of covering the conversation. With a mouse, hovering a bubble shows its time and actions as on the Mac. Cmd+K (Ctrl+K on other systems) jumps to a conversation, `/` goes to the message field, and `?` lists the shortcuts; turn off **Single-key shortcuts / ?** in Settings if voice input or a screen reader presses them by accident. Narrower windows use the phone layout.
- **Schedules**: a Pickle with a scheduled message or Cron run shows a clock on its tile and the next one in its second line. Inside the room, each scheduled message offers **Send now**, **Edit**, and **Delete**, and shows the images it will send with their count; tap one to open it. Cron runs appear among them in time order, read-only.
- **Rooms** look like the HUD conversation card. Tap a bubble to see what the Mac shows on hover or in its right-click menu: the sent time, **Copy Text**, **Edit in Composer** for your own messages, and **Open as Report**. Tap the working indicator for its elapsed time.
- **Sending**: while a Pickle runs, send delivers guidance to the current work; after it completes, send starts a follow-up. For a cancelled or failed Pickle, send resumes or retries the work. The arrow next to send offers **After this reply**, the Mac's scheduled times (in 15 minutes, in 1 hour, tomorrow at 10:00), and a custom time up to a week ahead. **After this reply** is unavailable for cancelled or failed Pickles; scheduled messages can carry photos. Picky's main room does not offer scheduled delivery. On a phone, Return inserts a new line and the send button sends. In a desktop browser, Return sends, Shift+Return inserts a new line, and Option+Return sends after the current reply, as in the HUD. While slash suggestions are open, the arrow keys select a row (hovering a row with the mouse selects it too), Return or Tab inserts it, and Esc dismisses the list; the list is announced to VoiceOver as the composer's suggestions. Confirming an IME composition does not send. In a Pickle, a message starting with `!` runs a shell command, as on the Mac. The settings chip beside send changes the Pickle's model, thinking level, fast mode, and completion notifications, as in [§8.3](#83-composer-behavior).
- **Commands**: type `/` in a Pickle composer to see matching slash commands, prompts, and skills. Tap a suggestion to insert it, add any arguments, then send. Type `@` to pick a file from the Pickle's folder, as in [§8.7](#87-file-mention-autocomplete).
- **Tool History**: tap a Pickle's activity summary, or the working indicator while it runs, to see the tools it called and each call's input and output. Long output is cut on the phone; the rest is on the Mac. Nothing of it is saved on the phone.
- **Add to Inbox**: the tray button on the room list puts a title, notes, photos, or files straight into the Mac's [inbox](#29-inbox) without asking Picky, so no AI turn runs. **Remind me** chooses when it arrives: now, in 1 hour, this evening, tomorrow morning, or a time within 90 days, with a notification then. On Android, sharing to Picky offers **Inbox** too.
- **Background work**: a summary above the Pickle composer expands into command and subagent states, elapsed time, and delivery results. When only background work remains, the composer sends a follow-up instead of guidance to an active response. Stopping an individual background task stays on the Mac.
- **Stop**: when background tasks are running, you choose between stopping the response only and stopping the background tasks too. Queued messages move back into the phone's composer.
- **Questions** from Pickles and Picky can be answered in the room.
- **Picky's Tasks**: the Picky room shows its background Tasks and its questions about handing work to a Pickle inside the conversation, where they started, as on the Mac: each Task with its state, elapsed time, details when you tap it, and **Stop** or **Continue**; a waiting question with **Cancel request**, **Don't hand off**, and **Hand to Pickle**; a question answered with **Hand to Pickle** as that Pickle's card with its status and **Open Pickle**, and any other answer as a line. When a waiting question scrolls out of view, the bar above the composer points back to it. The room list counts running Tasks, and a waiting question marks the room like other questions.
- **Reply**: tap an earlier message and choose **Reply** to include its text with your next message. Remove the quote above the composer to send without it.
- **Photos**: attach up to 10 images (20 MB each). They are saved on the Mac and sent as file paths, like files dropped on the HUD composer. A JPEG or HEIC photo larger than 2048 pixels on its long side is sent smaller; its chip shows **Original**, which sends that photo as it was taken instead (unless the original is over 20 MB, which the line under the photos says).
- **Shares from other apps** (Android): when Picky cannot confirm a share came from your phone's share sheet, it shows everything that was shared and asks first (**Continue** or **Discard**); it then asks before adding the text after a draft the conversation already has. Nothing is ever sent by itself.
- **Dictation**: the mic records on the phone; the Mac transcribes it with the speech recognition service and language set in Picky, adds the text to the composer, and does not send it. Recordings stop after 5 minutes and are deleted after transcription. If the Mac's speech recognition is not allowed, use **Dictation permission** → **Ask for permission** on the Mac first; a phone request never opens a permission prompt on the Mac.
- **Viewing images**: tap a screenshot or image on your phone to open it full screen. Double-tap to switch between **Fit** and **100%**, or pinch to zoom and drag to move around. **Save original** downloads the file stored on the Mac. It cannot restore detail lost if a smaller copy was sent.
- **Files**: links to files in a conversation, tool images, and artifacts open a read-only preview (text up to its first 1 MB, Markdown, images, PDF; HTML and SVG open with scripts disabled). Only files the conversation refers to can be opened. Picky's main room also shows images read by the main agent; these image rows last until the web app is turned off or Picky quits.
- **Room menu**: the Pickle header menu has the HUD's completion switches (**Report completion to the main agent**, **Notify in macOS when complete**, **Mark as unread when complete**), then **Rename**, **Duplicate**, **Rewind message…** (see [§9.4](#94-message-rewind), with the same undo row afterwards), **Compact**, **Stop task**, and **Archive**. The context meter in the header shows context usage and offers **Compact** too. An archived Pickle's menu offers **Restore** and **Delete**, which deletes after a second tap. Archiving shows an undo toast for a few seconds. **Turn off notifications for this room** stops every notification from that room on this phone, questions included; the room shows a crossed-out bell. Picky's room menu has **New conversation**, refused while Picky is working or a question waits.
- **Work panel**: the header opens Artifacts and Changes. Artifacts lists files apart from links and reports; links have a copy button. Changes has three views: **Uncommitted** (the working tree against the last commit, new files included), **Branch total** (everything since the branch left the default branch), and **Commits** (one commit at a time). When the branch has commits to push or pull, the panel can run push or pull on the Mac. The terminal stays on the Mac.
- **While the Mac is away**: when the Mac sleeps or the connection drops, the app still opens to the room list, Picky's room, and the Pickle rooms you opened on this phone, from a copy the phone saved (the newest 40 rooms, up to 3,000 messages each). When you open a room again, the phone shows its copy right away and gets only what changed since. The top bar shows **Offline**; tap it for the reason, **Last received** with the time of that copy, and **Retry now**. Sending waits until the connection is back. Unpairing, revoking, or **Disconnect this device** removes the copy.
- **Updates**: after you update Picky, the Home Screen app switches to the new version on its own while it is open and nothing is in progress (typing, a sheet or menu, photos not yet sent, a recording, or a command waiting for its answer). Drafts are kept.
- Messages you send to Picky from the phone do not show a cursor bubble or speak on the Mac.
- Mac-only features: Push to Talk, screen context, the terminal panel, Pi session sync, meetings, and dock drag.

### 15.4 Notifications

In the Home Screen app, open Settings and turn on **Pickle notifications** (iOS 16.4 or later, https entrance only). The phone is notified when a Pickle waits for your answer, finishes, or stops with an error, and when Picky replies to a message you sent from that phone within the last 30 minutes. Nothing is sent for the room you have open. On iPhone and iPad, the app icon badge counts the Pickles with something unread; Picky's own room does not count. On Android, the mark on the icon stays while a Picky notification does. A Pickle's notification goes away when you open that Pickle on the phone, or, if you read it on the Mac, the next time you open the app. **Send a test notification** checks the setup.

**Also while using the Mac** is off by default. Then a Pickle notification skips this phone when the Mac's keyboard or mouse was used in the last 2 minutes, because the dock already shows it. Notifications still come while the Mac's screen is locked, replies to requests sent from this phone still come, and when Picky cannot tell whether the Mac is in use, it sends. A skipped notification is not sent later. Each phone keeps its own setting.

**New inbox items** and **Alarms** (both on by default) turn those notifications off for this phone only. The ringing alarm row on the room list, your other devices, and Telegram are unchanged. A ringing alarm on the room list can be snoozed for 5 minutes or dismissed, as on the Mac.

When both phone notifications and Telegram are on, **Where Pickle notifications go** on the Mac's **Remote access** page sends Pickle notifications, inbox items, and alarms to **Both**, only the **Phone app**, or only **Telegram**, so the same one doesn't arrive twice. Picky's questions and replies to requests sent from the phone always go to the phone app.

On Android, Chrome judges notifications on the phone and may hide one as **Possible spam**. Tap **Show notification** on it, then choose **Always allow**. Picky can't turn this check off; Settings on an Android phone says the same under the notification switches.

### 15.5 Devices and revoking

The Mac lists paired phones under **Paired devices** with their last connection, the entrance and address it came from, and notification state. **Revoke** disconnects that phone at once; it needs a new pairing code to come back. On the phone, Settings → **Disconnect this device** does the same from the other side. A device not used for 90 days while it could connect is disconnected automatically: time the Mac was off or asleep, remote access was off, or remote access was locked does not count, so leaving the Mac off for months does not disconnect your phones. Devices paired before Picky counted this way start with their calendar age, at most 76 days: right after the update none is disconnected, and an older one shows **Disconnects automatically in 14 days**. A device within 14 days of it shows **Disconnects automatically in N days**; opening Picky on that phone before then keeps it. A phone disconnected this way says **This device was disconnected after a long time unused** when you open it, and you pair it again from the Mac. A device you revoke on the Mac gets no such reason.

**Allow “Always allow” for Vault from phones and browsers** (off by default) lets Vault approvals on paired phones and browsers offer **Always allow**. With it off they offer **Allow once** and **Allow in this conversation**, and say that Always allow is chosen on the Mac. Turn it on only if you need it: whoever has one of those devices can then let Picky use that credential without asking again. Telegram still leaves Always allow to the Mac.

Picky keeps remote access data in `~/Library/Application Support/Picky/Remote/`: paired devices (only token hashes), notification keys, an audit log of pairing (including each request the Mac was asked to confirm and how it ended, and pairings that skipped the question on a trusted network), commands, and file access (for a `!` shell command it records the length and the first 80 characters with tokens and passwords masked, and never message text or recordings), and uploaded photos (deleted after 7 days).

**Recent activity**, further down the same page, lists what came in through remote access, newest first: the time, the device, what it did (a pairing and how the Mac answered, a message and to which room, a `!` command's masked opening, a file opened, tool history read, an inbox item added, a refused answer, a lock or turning back on, an automatic revoke), and the entrance and address. Pick a device to see only its lines, and **Show more** for older ones. The line where a device first connects from an address it had not used before is marked **New address** (a phone on mobile data moving within its carrier's block is not new). Picky works this out from its own log on this Mac; it looks nothing up and shows no notification for it. The list reads the log file itself, so it works with remote access off.

#### If you lose a phone

From another paired phone or browser, open Settings → **Lock remote access** and confirm once; from Telegram, send `/lock` and press **Lock**. Every phone and browser, the one you locked from included, is cut off at once and shows **Remote access is locked** until the Mac turns it back on. Their pairings are not removed, and their saved conversations and drafts stay on each device but are not shown while locked. Telegram keeps working. Notifications stop after one that tells your other devices it was locked. Remote access can be turned back on only on the Mac (a phone or Telegram cannot): Picky Hub → Remote access shows who locked it, when, and from where at the top, with the paired devices. **Revoke** the lost one there, then click **Turn back on**; the remaining devices carry on without pairing again. This works with Picky closed too, as long as the background work keeps remote access open; the Mac shows the lock when Picky opens, with a lock mark on the sidebar's **Remote access**. If an older Picky app is connected, locking is refused, because it could not turn it back on. If the Mac cannot save the lock (a full disk, for example), it stays locked until the Mac restarts; whoever locked and the Hub say so, and Picky keeps trying to save it. If the Hub ever cannot turn it back on, turn remote access off in the Hub (web and Telegram), delete `~/Library/Application Support/Picky/Remote/remote-lock.json`, and turn it on again.

### 15.6 Telegram

Under **Messengers** on the **Remote access** page, a Telegram bot carries the Picky conversation to Telegram: what you send the bot goes to Picky on this Mac, and Picky's reply comes back to the chat. It reaches only the Picky conversation, not Pickle rooms. The Mac only opens outgoing connections to Telegram, so no Tailscale or Cloudflare setup is needed, and the web app can stay off. Picky has to be running and the Mac awake.

#### Ask Picky to connect it

The quickest way is to tell Picky "connect Telegram" (or "Telegram 연결해 줘"). Picky checks the state, walks you through the parts only you can do, and connects the rest with the `picky telegram-*` commands:

- **Create the bot**: Picky opens @BotFather for you. Send `/newbot`, choose a name and a username ending in `bot`, and tap the token BotFather sends to copy it. Don't paste the token into the conversation; tell Picky it is copied, and Picky reads it from the clipboard on this Mac.
- **Confirm on the Mac**: Picky opens **Remote access** with the confirmation below. Telegram turns on only when you press **Turn on** there, and a token other than the saved one replaces it only when you press **Replace** (or **Replace and turn on** while Telegram is off); until then nothing is saved. If another dialog is open in the Hub, the confirmation waits until you close it. If Picky asks again before you answer, the dialog stays and answers the newer request. The token is kept in the Keychain. Picky can't do this for you, and a request from your phone or from Telegram can't connect Telegram or make a connection link.
- **Press Start**: the **Remote access** page shows a one-time connection link as a QR code. Scan it with your phone's camera, open it in Telegram, and press **Start**. If the Telegram app is installed on this Mac, Picky can also open the link in it for you (never in a browser). Picky itself never sees the link, so it can't pass it on. Tell Picky once you pressed Start, and it checks that the account is connected.

If you ask Picky to do every step and Telegram Web is signed in in Chrome, Picky can create the bot in its chat with @BotFather, without opening your other chats; you still confirm on the Mac and press Start.

#### Connect it yourself

1. In Telegram, message **@BotFather**, send `/newbot`, and copy the token it gives you.
2. On the Mac, turn on **Telegram**. Picky asks you to confirm: the account you approve uses Picky with the same permissions as typing on the Mac (it can read files, run commands, and create Pickles), bot chats go through Telegram's servers and are not end-to-end encrypted, and a leaked token or account lets someone else operate this Mac.
3. Paste the token into **Bot token** and press **Save**. It is stored only in this Mac's Keychain, never in the settings file.
4. While Telegram waits for an account, the page shows a QR code and a connection link. Scan the QR code with your phone, or open the link in Telegram on this Mac, and press **Start** in the chat with your bot. The link works once, for 10 minutes; whoever opens it becomes the account Picky answers, so don't send it to anyone.
5. Without the link: send your bot any message (for example `/start`). The bot answers with an 8-character connection code that works for 10 minutes. On the Mac, choose to connect with the code from the bot, enter it, and press **Connect**. Five wrong codes cancel every code the bot sent and the link; message the bot again for a new code.

From then on the bot answers only that account, and only in its private chat with the bot; messages from other people, groups, channels, and forwarded messages are ignored. **Disconnect** on the Mac removes the account; nobody can change it from Telegram. Turning Telegram off keeps the connected account, so turning it on again lets that account in without a new code. To take access away from an account, press **Disconnect** while Telegram is on, or revoke the bot's token in @BotFather.

In the chat:

- Text and photos go to Picky like a message typed on the Mac, without screen context.
- Voice messages up to 10 minutes are written out on this Mac, and the bot quotes what it heard before Picky answers (🎙️ "…"). A caption is added after the words. If the Mac can't write it out (speech recognition isn't allowed, or nothing was said), the bot says so; send it as text. Other audio, video messages, and other files are not accepted.
- Use Telegram’s **Reply** to include a quote from an earlier message. Replying to a Pickle notification still sends your message to the main Picky conversation, not to the Pickle.
- Messages are sent one at a time, in the order you sent them. While Picky is working on something from the Mac, the bot says it will send yours once that finishes. A message you type on the Mac interrupts a Telegram request, and the bot says so. Long replies arrive in numbered parts.
- When Picky asks a question, the bot shows buttons (pick one, or pick several and **Submit**) or asks you to answer with a message; several questions come one at a time. Vault and Gmail approvals show their choices as buttons too: Vault offers **Allow once**, **Allow in this conversation**, and **Don't allow** (**Always allow** only on the Mac), and Gmail **Allow** and **Don't allow**. Other approval cards Picky draws itself have to be answered on the Mac or in the web app.
- `/new` starts a new Picky conversation, like **New conversation** on the Mac. It is refused while Picky is working or a message is waiting; stop it first with `/stop`. `/status` shows whether the Mac is connected, whether Picky is busy, and how many Pickles are running or waiting, without asking the AI. `/stop` stops the current reply and drops messages still waiting. `/help` lists these, and the bot's command menu in Telegram shows them. Other `/` commands are refused rather than passed to Pi.
- **Telegram notifications** tell you in Telegram when a Pickle finishes, stops, or waits for an answer, when a new [inbox](#29-inbox) item arrives (📬 with its title only, and how many attachments it has; ask Picky in the chat to read it), and when an alarm rings. By default they are not sent while the Mac had keyboard or mouse input in the last 2 minutes; turn on **Also while using the Mac** to always get them. A completion report Picky writes within 30 minutes of a message you sent from Telegram also comes to the chat.

Other commands for the terminal: `picky telegram-status` (add `--wait-owner <seconds>` to wait for an account; Picky itself checks once after you say you pressed Start instead), `picky telegram-link` (a new connection link, shown on the **Remote access** page; `--open-here` also opens it in the Telegram app on this Mac, if it is installed), and `picky telegram-off`.

The page shows the connection: connecting, waiting for an account, connected, reconnecting (with why, such as Telegram limiting requests), or failed (such as a refused token, or the bot being used by a webhook or another program). The audit log in `Remote/` records codes sent, approvals, disconnects, and what each message did on the Mac (its length, not its text), never the token.

## 16. Operating Mac apps

Ask Picky to do something in another app, such as "add these three items to my Reminders list" or "fill in this sign-up form", and it can click, type, and choose menu items in that app for you. Picky works in the background: it doesn't bring the app to the front or move your pointer, so you can keep using other apps meanwhile. Picky needs **Accessibility** access for this ([13.7](#137-screen-overlays-notifications-and-privacy)).

To find what to press, Picky reads the app's window as text, such as button names and the contents of fields, and sends that text to your AI service, the same way it sends screen context.

### 16.1 Who operates apps

- **Picky** (the main agent) operates apps itself when you ask it to do something in one, even when that takes several steps. It doesn't hand this to a Task, and Tasks can't operate apps. When you ask how or where to do something instead, Picky guides you through it ([6.2](#62-step-by-step-guides)). When a file, a command-line tool, or a web API can do the job, Picky uses that first.
- With DevTools open on the tab in Chrome 159 or later, ask a Pickle to read or resolve DevTools comments, or highlight a page element or network request in DevTools.
- **Pickles** and **Pi in your terminal** use the same `picky device` and `picky chrome` commands. They learn how from the **Picky app control skill** and the **Picky Chrome skill**; install them from **Hub → Plugins → Skills**.
- Pages in Google Chrome are operated in your own Chrome, signed in as you are, through Chrome's remote debugging. This needs Chrome 144 or later. Turn it on once at `chrome://inspect/#remote-debugging`; when it is off, Picky opens that page in Chrome for you. The first time Picky connects, Chrome asks you to allow it; the connection stays while Picky runs. By default Picky presses Allow for you after a 5-second countdown in a card at the top-right corner. The card names who is connecting and offers **Allow now**, **Cancel auto-allow**, and **Allow right away from now on**. If it reads **Couldn't press Allow**, press Allow in Chrome yourself; when Picky lacks Accessibility access, the card also offers **Open Privacy Settings**. Change the wait or turn it off in **Settings → Advanced and diagnostics → Operate apps → Auto-allow or deny Chrome connections** (Off, allow after 3, 5, or 10 seconds, allow right away, or deny after 3, 5, or 10 seconds). With a deny choice the card counts down to pressing Cancel in Chrome and offers **Deny now** and **Cancel auto-deny**; the command that asked then cannot connect. Chrome does not say which program asks, so a connection another program asks for at the same moment can be allowed too. Picky does other work in a new tab and leaves the tab you are on alone, unless the task is about that page.
- To find the right page, Picky reads the titles and addresses of the matching tabs and the page as text, and sends them to your AI service, the same way it sends screen context.
- In other apps, the agents also find the app's pop-up menus and alerts, which open as windows of their own, and can choose files in an app's Open panel, for example to attach a file in a chat app. Picky selects the files, checks that the panel shows exactly those, and only then presses Open; otherwise it stops without opening anything.
- Besides clicking and typing, the agents can run JavaScript in a page, read its console and network requests, take screenshots, and measure performance (traces and Lighthouse). Picky does not send a trace's page addresses to Google's Chrome UX Report service. Extension and web app tools are not available, because Chrome allows them only for a browser started for that purpose.
- Pages in Microsoft Edge and Brave are not operated. Other apps, including Safari, are operated in your own windows.
- Picky can operate the app in front too. Bringing that app forward yourself, or an app coming forward on its own (opening a chat window, for example), does not stop Picky.
- If one of Picky's clicks or keys brings the app it is operating in front of the app you were using, Picky puts your app back in front, unless you clicked, typed, or switched apps in the meantime. Opening an app or a web page on purpose is left as it is.
- Picky runs one operation at a time on this Mac. A request that arrives meanwhile is turned away, and the agent can try again later.

### 16.2 What stops Picky

Picky does not ask before it operates an app or a Chrome page. A click, typing, a menu choice, going to an address, and uploading or attaching a file all run as soon as the agent sends them, for Picky, Pickles, Pi in your terminal, and requests you sent from your phone. The agent is the one who decides, so ask for what you want done.

Five things still stop it:

- **Operate apps** turned off. Every request is refused and the agents are told so ([16.3](#163-settings)).
- An app on **Apps Picky won't operate**, and the apps that are always off limits ([16.3](#163-settings)).
- A step-by-step guide on screen ([6.2](#62-step-by-step-guides)). While Picky is showing you where to click, it refuses to click or type itself.
- Files Picky never uploads or attaches: files in hidden folders, keychains, browser profiles, and Picky's own data.
- A step the agent marks for confirmation, such as the final **Submit**. It asks **Continue with this step?** with **Continue** and **Cancel**. For a request you sent from your phone, the question appears in the Picky room on the phone like Picky's other questions, and the Mac shows it too; answer on either. Picky waits up to about two minutes. No answer, closing the question, or **Cancel** all mean no, and the agent is told not to try again.

### 16.3 Settings

| Setting | Where | Default | Behavior |
| --- | --- | --- | --- |
| Operate apps | **Advanced and diagnostics → Pi runtime → Built-in tools** | On | When off, every request to operate an app is refused and the agents are told so. |
| Apps Picky won't operate | **Advanced and diagnostics → Operate apps** | Empty | **Add app…** picks an app from Applications. Picky refuses every request that touches a listed app, even one that only reads it. Listing Google Chrome also stops Picky from operating Chrome pages. The **Operate apps** card that holds this list is hidden while **Operate apps** is off. |
| Action speed | **Advanced and diagnostics → Operate apps** | Balanced | How long Picky waits for its cursor before it clicks or types in an app. **Deliberate** acts after the cursor reaches the element and presses it, **Balanced** waits only while the element is near, and **Fast** acts right away while the cursor catches up. The ring around the element shows where Picky acts at every speed. With Reduce Motion on, and in Chrome pages, Picky acts right away ([16.4](#164-while-picky-works-and-stopping-it)). |
| Auto-allow or deny Chrome connections | **Advanced and diagnostics → Operate apps** | Allow after 5 seconds | **Off**, **Allow after 3/5/10 seconds**, **Allow right away**, or **Deny after 3/5/10 seconds**: how Picky answers Chrome's remote debugging prompt when it connects ([16.1](#161-who-operates-apps)). |
| Count as away after | **Advanced and diagnostics → Operate apps** | 5 minutes | **2**, **5**, **10**, or **15 minutes** without keyboard, mouse, or trackpad input before Picky treats you as away and may finish a step with the app in front ([16.4](#164-while-picky-works-and-stopping-it)). Once the display sleeps or the screen locks, nothing is done in front, so a time at or past your display sleep setting leaves those steps to you. |
| Ignore keep-awake tools | **Advanced and diagnostics → Operate apps** | Off | When on, a keep-awake tool such as Amphetamine, KeepingYouAwake, Lungo, Caffeine, Theine, or `caffeinate` keeping the display on no longer counts as you being at the Mac. A playing video, a call, or a presentation keeping the screen on still does. When off, Picky tells the agent about this setting when such a tool was the reason it handed a step back. |

Terminals, password managers, System Settings, Keychain Access, macOS password and login prompts, and Picky itself are always off limits, whatever this list says. Picky also refuses keyboard shortcuts that would change the address bar or switch tabs.

### 16.4 While Picky works, and stopping it

- The activity chip near the cursor shows **Operating** with the app's name, such as **Operating TextEdit**.
- Before each click, typing, or menu choice, a blue ring marks the element and Picky's cursor flies beside it and presses it. Whether the action waits for the cursor depends on **Action speed** ([16.3](#163-settings)); at **Fast** the action happens while the cursor is still on its way. A small ripple spreads from the element when the step worked, and the cursor shakes its head when it didn't. Over several steps the cursor moves from one target to the next, then returns beside your pointer when Picky is done. It appears even when **Show Picky Cursor** is off.
- The window being operated gets a blue border and a tag on its top edge naming who is at work: **Picky** (or the name you gave the main agent), the Pickle's title, or **Agent** for a terminal or script. Work by a subagent adds **subagent** after the name. Between two requests from the same agent, the border turns dashed and both the tag and the chip say **Preparing next step**. A window that fills the screen gets the border just inside its edges. The border hides while the window moves and when most of it is covered, and it goes when the work ends.
- While you are using the Mac, Picky never brings a covered window forward. When something else covers the element, the cursor waits at a visible part of that window without a ring; when the window can't be seen at all (minimized, on another Space), nothing moves on screen.
- When you are away from the Mac (no keyboard, mouse, or trackpad input for the time set in **Count as away after**, five minutes by default, and nothing keeping the display awake: a video, a call, a presentation, or a keep-awake tool such as Amphetamine or `caffeinate` unless **Ignore keep-awake tools** is on), Picky brings the window forward to finish a step it can't do from behind, such as a popup menu, and keeps it in front for the rest of the request. When the request ends, your app comes back to the front unless you clicked or typed meanwhile. Any input from you after the window came forward, moving the pointer included, stops the work as a takeover. A locked screen, a sleeping display, a screen saver, or the login window never gets input in front, and while you are using the Mac Picky stops and says why instead. Minimized windows and windows on another Space are still handed back to you.
- In Chrome pages the cursor does not fly. After a command acts on a tab, the Chrome window showing that tab gets the same border for a few seconds, and the chip says **Operating Google Chrome**. When the agent works in a tab you are not looking at, the window gets no border and the chip says **Operating a background Google Chrome tab**. Picky finds the window by the tab's title, so when two windows show tabs with the same title, neither gets the border.
- With Reduce Motion on, only the ring appears.
- If you click in the window Picky is operating, or type while that app is in front, Picky stops before its next step and tells the agent you took over. Picky tells your own clicks and keys apart from the input it sends. Clicking and typing in other apps does not stop it, and neither does anything you do in a Chrome page Picky is operating.
- To stop Picky's own work, use the main agent's **Stop** pill or press Escape twice ([5.1](#51-main-agent-activity-questions-and-cancellation)). To stop a Pickle's work, stop that Pickle.
