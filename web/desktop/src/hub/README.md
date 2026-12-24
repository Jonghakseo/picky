# The Hub window

`main.tsx` keeps one connection, navigator and dialog host for the life of the window and draws `web/ui`'s `HubWindow` with the pages
of `registry.ts`. `web/ui` draws; a file in `pages/` brings its page's data and actions from client-core.

## A page module

`pages/<page>.tsx` exports `page: HubPageModule`: a function of the `HubHost` (`host.ts`) that returns the page's `HubPageEntry`.

- The function runs before the page is shown and starts nothing. Subscriptions belong in the component, which is made on the first
  visit and then kept: `useTopic(host, topic)`, or `useTopic(host, topic, isActive)` where the Mac's page stops work while hidden.
- `host.source.command(...)` never rejects. Show `error.message`; with `uncertain` the topic says what really happened.
- What client-core does not have yet goes through `usePendingTopic` (stays undefined) and `pendingCommand` (is refused). Undefined
  draws the page's loading state or `PendingPage`. When the name exists, use `useTopic` and `source.command`.
- `host.isConnected`, `host.settings`, `host.say`, `host.openLink`, `host.openPickle` and `host.fillConversation` are there for every
  page. The window itself tells the user that the Host is gone.
- A model two pages use is a function in `shared/`, read with `host.shared(thatFunction)`. Parts of one page drawn on another are in
  `parts.tsx` and arrive as the second argument (dashboard, statistics).
- Import the page's style sheet from its module. A page that scrolls by itself sets `ownsScrolling`, as in the hub harness.

```tsx
import "@ui/hub/calendar/calendar.css";
import { CalendarPage } from "@ui/hub/calendar/CalendarPage";
import type { HubPageModule } from "../host";
import { PendingPage } from "../Pending";
import { pendingCommand, usePendingTopic } from "../topics";

export const page: HubPageModule = (host) => ({
  component: (props) => {
    const data = usePendingTopic<CalendarData>(host, "calendar", props.isActive);
    if (!data) return <PendingPage page="calendar" />;
    return <CalendarPage {...props} data={data} actions={{ ...rest, load: (span, isForced) => void pendingCommand(host, "calendar.load", { span, isForced }) }} />;
  },
});
```

Test a page without the others: `RecordedSource` (`../page/source.ts`) holds topics, answers commands and notes what was sent.
A page's checks in Chrome are a file of its own in `tools/hub-checks/`; `tools/hub-check.ts` runs them all.
