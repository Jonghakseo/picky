---
id: github-pr
kind: guide
level: advanced
publishedOn: 2026-11-03
order: 22
---

# Follow GitHub pull requests

Check reviews and CI on the PRs your Pickles open from the HUD, and hand a new review or CI failure to the Pickle.

## 1

In Hub, open Integrations and find the GitHub card. If this Mac has no GitHub tool (gh), press “Set up GitHub”, then “Sign in to GitHub”. Press “Copy code and open GitHub”, enter the one-time code from the card in your browser, and approve; the card connects by itself. With “Follow PRs” on, Picky follows the PR open for the branch in each Pickle's work folder, and pressing a row in the list opens that Pickle. Turning the switch off stops new-activity alerts and auto-management.

![Follow GitHub pull requests (1)](../../../Picky/Resources/HubGuides/guide-github-pr-1-en.png)

## 2

The context line on a Pickle's card shows a PR badge. Press it to see reviews, unresolved conversations, and CI. Depending on the PR, you can also merge, turn on auto-merge, or update the branch in the same panel. A merge asks you to confirm the method and the commit before anything is sent to GitHub.

![Follow GitHub pull requests (2)](../../../Picky/Resources/HubGuides/guide-github-pr-2-en.png)

## 3

A new review or CI failure appears in a box at the top of the badge's panel. Press “Hand to the Pickle” and the Pickle reads the new activity and responds. The response style decides how: the line under the box says which one is used, and the arrow lets you pick another style or choose “Write one and hand over…” to give an instruction for this time only. To skip pressing it each time, turn on “Manage this PR automatically” and pick a style; you can fill in “Add for this PR only” even with auto-management off, and its text goes along every time this PR is handed over. You can edit styles or add your own on the GitHub card in Hub Integrations. “Later” folds the box into one line.

![Follow GitHub pull requests (3)](../../../Picky/Resources/HubGuides/guide-github-pr-3-en.png)
