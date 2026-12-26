---
id: memory-cleanup
kind: guide
level: advanced
publishedOn: 2026-11-07
order: 32
---

# Let Picky tidy memories

Picky finds duplicate and outdated memories and tidies them up. Apart from masking secrets and merging exact duplicates, you choose what changes.

## 1

Memory in Hub lists the rules and decisions Picky and Pickles remember, and you can edit them. With Automatic memory cleanup on, Picky rereads the related memories while you're away and tidies them. If you never step away, it still does this once a day when there are new conversations. Cleanup sends conversation summaries, memories, and instruction files such as AGENTS.md to the memory cleanup model, which uses model quota.

![Let Picky tidy memories (1)](../../../Picky/Resources/HubGuides/guide-memory-cleanup-1-en.png)

## 2

Masking secrets and merging exact duplicates happen right away; everything else waits as a suggestion. In Review, compare before and after and apply only the ones you pick. Undo reverts the latest cleanup.

![Let Picky tidy memories (2)](../../../Picky/Resources/HubGuides/guide-memory-cleanup-2-en.png)
