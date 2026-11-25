---
id: github-pr
kind: guide
level: advanced
publishedOn: 2026-11-03
order: 22
---

# Watch GitHub pull requests

Check reviews and CI for the PRs your Pickles open on the Pickle's card, and hand a new review or CI failure to the Pickle.

## 1

In Hub, open Integrations and find the GitHub card. If this Mac has no GitHub tool (gh), press “Set up GitHub”, then “Sign in to GitHub”. Press “Copy code and open GitHub”, enter the one-time code from the card in your browser, and approve; the card connects by itself. With “Watch PRs” on, Picky watches the PR open for the branch in each Pickle's work folder. Turning the switch off stops new-activity alerts and auto-management. While it is on, the Response style list under it lets you edit the instruction sent to the Pickle, or add one with “Add response style”.

![Watch GitHub pull requests (1)](../../../Picky/Resources/HubGuides/guide-github-pr-1-en.png)

## 2

The line under the title on a Pickle's card shows a PR badge. Press it to see reviews, unresolved conversations, and CI. Depending on the PR, you can also merge, turn on auto-merge, or update the branch in the same panel. A merge asks you to confirm the method and the commit before anything is sent to GitHub.

![Watch GitHub pull requests (2)](../../../Picky/Resources/HubGuides/guide-github-pr-2-en.png)

## 3

A new review, comment, or CI failure appears in a box under the merge status line of the badge's panel. Press “Hand to the Pickle” and the Pickle reads the new activity and responds. The line above the buttons says which response style is used; the arrow lets you pick another style or choose “Write one and hand over…” to give an instruction for this time only. To skip pressing it each time, pick a response style under “Manage this PR automatically” and turn its switch on. On a PR managed automatically, approvals, an all-green CI, and conflicts with the base branch go to the Pickle too. Text you write in “Add for this PR only”, behind the settings button (Auto-management settings), goes along every time this PR is handed over.

![Watch GitHub pull requests (3)](../../../Picky/Resources/HubGuides/guide-github-pr-3-en.png)
