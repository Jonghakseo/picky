---
id: pi-handoff
kind: guide
level: advanced
publishedOn: 2026-10-12
order: 24
---

# Hand a Pi session to Picky

Hand the work from a Pi terminal to a new Pickle and keep going.

## 1

Run Picky, install “Pi conversation handoff” from Hub → Plugins, then run `/reload` in Pi. In the Pi terminal, type `/handoff-to-picky` followed by what to do next. If Pi is busy and you give no instruction, the Pickle carries on with the same work.

![Hand a Pi session to Picky (1)](../../../Picky/Resources/HubGuides/guide-pi-handoff-1-en.gif)

## 2

If Pi is working, it stops the current response and Picky creates a new Pickle in the Dock. Pi prints the new Pickle's title. If Pi is idle, no new work starts even if you provided an instruction; Picky pins a completed Pickle card in the Dock instead.

![Hand a Pi session to Picky (2)](../../../Picky/Resources/HubGuides/guide-pi-handoff-2-en.gif)

## 3

If you handed off while Pi was working, your instruction becomes the new Pickle's first request and runs automatically. Open its card from the Dock to check progress. It also carries over the working folder and conversation from Pi.

![Hand a Pi session to Picky (3)](../../../Picky/Resources/HubGuides/guide-pi-handoff-3-en.png)
