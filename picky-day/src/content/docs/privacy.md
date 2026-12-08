---
title: Privacy
description: What the Picky app, the optional Picky account, and the Picky website collect.
lastUpdated: 2026-12-07
---

Picky is a local-first app, and this notice keeps the app, the optional account, and the website apart because they behave differently.

## The Picky app

The Picky app sends no telemetry or usage analytics. Your requests, screen context, and conversations stay on your Mac, except for what you send to the AI models, tools, and plugins you choose to use. Those services handle that data under their own terms. While Picky is idle, **Automatic memory cleanup** (on by default, on the Hub's **Memory** page) also sends summaries of recent conversations, your memories, and documents from those conversations' project folders and `~/.pi/agent` to the AI model you set up.

By default, speech recognition and spoken replies use macOS. macOS recognizes speech on your Mac when it can for your language; otherwise it may send the audio to Apple. If you choose another speech provider in Settings, your speech or the reply text goes to that provider. Meeting recordings, transcripts, and notes are stored on your Mac, and a recording leaves it only if you transcribe it with Groq. The transcript and the meeting's details go to the AI model you set up, to write the notes and, while you record, to suggest action items unless you turn off **Find action candidates during meetings**. In Picky Hub, **Delete Recording File** removes a meeting's audio, and **Delete meeting** removes the meeting with its audio, transcript, notes, and action items.

Values you save under **Vault** in Picky Hub are kept in your Mac's Keychain and are not sent to Picky's servers. When Picky uses a value, your Mac sends it over HTTPS to the site the item names or types it into a Chrome tab on that site. A token that names no site can go to any site and into a command, which can send it on. Importing passwords from Chrome reads them on your Mac.

The app contacts Picky-operated addresses only in these cases:

- **Update checks**: Picky reads `https://dl.picky.day/appcast.xml` when it starts and every 4 hours while **Check for updates automatically** is on (the default), or when you choose **Check for updates**, and downloads the update when you choose **Update**. These requests reach Cloudflare, which serves `dl.picky.day`, with your IP address and the app version, like any web request.
- **Feedback**: when you choose **Send feedback** in Picky Hub, your message, the attachments you add, and, if you leave them on, diagnostics (error logs by default; known secrets such as API keys are masked, but logs may still contain sensitive text) are posted to the maintainer's Slack workspace. When you ask Picky to report a problem, Picky writes the report from your conversation and sends it the same way, with recent logs unless you ask it not to. Nothing is sent until you choose **Send** or ask Picky to send the report.
- **Phone access**: off by default. When you turn it on, traffic goes between your own devices over the network path you set up (your Tailscale tailnet or Cloudflare Tunnel). Optional notifications go through your browser's push service.

## Picky account (optional)

A Picky account is optional, and the Picky app works the same without one. When you sign in with Google, `api.picky.day` confirms who you are.

- **What we receive from Google**: your Google account identifier, email address, name, and profile picture URL. Picky requests only the `openid`, `email`, and `profile` scopes.
- **What we record with it**: for each sign-in session, your IP address, browser details (user agent), and when the session was created and expires. We use these to show where you are signed in and to protect sign-in. To limit bursts of sign-in requests, we also briefly count requests per IP address.
- **What we do not keep**: Picky's servers do not store Google access, refresh, or ID tokens, and signing in to a Picky account gives Picky no access to your Gmail, Drive, Calendar, or other Google account data. The optional service connections below are separate and run only on your Mac.
- **Use and sharing**: we use this information only to sign you in and manage your account. We do not use it for advertising, sell it, use it for analytics or AI model training, or transfer it to anyone else. Picky's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.
- **Where it is stored**: in a Cloudflare D1 database.
- **How long we keep it**: account information stays until you delete the account. Sessions expire at most 7 days after you last use them, and a daily cleanup job deletes expired sessions. The same job deletes unfinished sign-in records once they expire and per-IP request counts after a day.
- **Signing out and deletion**: signing out deletes that session on the server right away. To delete your account, ask through **Send feedback** in Picky Hub; we delete the account, its Google link, and every session. Picky's servers hold no Google token, so remove the Google-side connection yourself under [Third-party apps & services](https://myaccount.google.com/connections) in your Google Account.

## Service connections (optional)

In Picky Hub, under **Integrations**, you can connect Notion, Google Workspace, and Gmail to your own accounts. Connecting is optional, and Picky works the same without it. The connection runs on your Mac and does not go through Picky's servers.

- **What Picky can read**: only the items you choose when you connect. For Google Workspace these are Calendar, Docs and Sheets, and Drive (only files you pick or Picky creates). Gmail is a separate card: it connects only after you set it up with an OAuth client in your own Google Cloud project, and Picky's own Google client never requests Gmail access. Picky can read mail and create drafts, and never sends mail. To be asked before each Gmail action, turn on "Confirm before Gmail actions" on the Gmail card in the Hub. It is off by default. Picky reads this data when a task you asked for needs it. With Calendar connected, Picky also reads your events to show them in the Hub's **Calendar** and, unless you turn off **Import meetings from calendar**, to bring upcoming meetings into **Meetings**.
- **Where sign-in details are stored**: Google sign-in details are stored in your Mac's Keychain and are not sent to Picky's servers. Notion's sign-in details are stored in a file on your Mac.
- **Where the data goes**: Google data travels between your Mac and Google, and Notion data between your Mac and Notion's service. What Picky reads for a task becomes part of the conversation, so it may be sent to the AI model provider you set up to produce an answer. That provider handles it under its own terms.
- **What stays on your Mac**: what Picky reads also stays in that conversation's history on your Mac, in Picky's conversation file and in Pi's session file (under `~/.pi/agent/sessions`). Deleting a Pickle in Picky removes Picky's file, but Pi's session file can remain. You can delete it yourself. When Picky reads a document for a Task or for a meeting's materials, the Task's own record stays in Picky's folder on your Mac, and a short summary of a meeting's material stays with that meeting until you remove the material or delete the meeting. A meeting brought in from Calendar keeps its event's title, time, attendees, place, call link, and description on your Mac until the meeting is deleted.
- **How Picky uses it**: only for the tasks you ask for and for Picky's calendar and meeting features. Picky does not use this data for advertising, does not sell it, and does not use it to train AI models. Picky's use and transfer of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.
- **AI models**: Picky does not use Google user data to develop, improve, or train AI or machine-learning models, and does not send it to any AI service for that purpose. Google data reaches an AI model only for a task you asked for, for a meeting's briefing when you ask for one or turn on **Auto briefing**, and for the notes and action items of a meeting you record, which include its event's title and attendees. Only the provider you configured in Picky receives it, including when **Automatic memory cleanup** rereads summaries of those conversations. Picky does not operate that provider and does not receive the data back from it. The use of raw or derived user data received from Google Workspace APIs will adhere to the Google User Data Policy, including the Limited Use requirements.
- **How it is protected**: data moves between your Mac and Google over encrypted HTTPS connections. Sign-in details stay in your Mac's Keychain, and Picky's servers never receive Google data or tokens.
- **Disconnecting and deletion**: choose **Disconnect** on the service's card in Picky Hub. For Google, Picky deletes the sign-in details from your Keychain and asks Google to revoke its access. If your Mac is offline, the local details are still deleted, but Google's access stays until you remove Picky under [Third-party apps & services](https://myaccount.google.com/connections) in your Google Account. You can always remove it there. For Notion, **Disconnect** signs out on your Mac.

## This website

`picky.day` uses Google Analytics 4, loaded through Google Tag Manager, to count visits and downloads. It records:

- pages viewed, the referring page, and time on page,
- approximate location (country and city, derived from your IP address; Google Analytics 4 does not store the IP address itself),
- browser, operating system, device type, and screen size,
- clicks on download buttons, with which button was used.

Google Analytics sets first-party cookies named `_ga` and `_ga_<ID>` to tell repeat visits apart. They last up to two years. We do not use advertising features, Google signals, or cross-site tracking, and we do not combine analytics with any other data. Google Analytics keeps event data for 14 months, and data tied to a visitor's identifier for 14 months after their last visit.

Google processes this data as described in [How Google uses information from sites or apps that use our services](https://policies.google.com/technologies/partner-sites). To opt out, block cookies for `picky.day`, use a content blocker, or install the [Google Analytics opt-out browser add-on](https://tools.google.com/dlpage/gaoptout).

## Hosting

The website and downloads are served by Cloudflare. Cloudflare processes request data such as IP addresses to deliver and protect the site; see the [Cloudflare privacy policy](https://www.cloudflare.com/privacypolicy/).

## Questions

Use **Send feedback** in Picky Hub to ask about this notice. When this notice changes, the date at the bottom of the page changes too.
