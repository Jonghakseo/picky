---
id: vault
kind: guide
level: intermediate
publishedOn: 2026-11-25
order: 37
---

# Keep an API token in the Vault

Keep an API token in the Vault, and Picky and Pickles use it without seeing the value. You choose whether they tell you or ask first.

## 1

In Vault in Hub, choose Add, then API token, and enter a name and the token. Enter the hosts it goes to, and it is attached only to requests to them; say what it is for, and Picky and Pickles can tell when to use it. The token stays in this Mac's Keychain. To bring in passwords saved in Chrome, choose Import.

![Keep an API token in the Vault (1)](../../../Picky/Resources/HubGuides/guide-vault-1-en.gif)

## 2

Open the item and choose what happens Before use. The default is “Notify, then use unless stopped,” after 5 seconds. With “Ask before use,” it is used only after you allow it in the conversation; with “Use without asking,” it is used right away. Scheduled jobs follow each item's setting too. For an item set to “Ask before use,” the question appears in the main conversation; if you don't answer within the job's time limit (10 minutes by default), the run stops.

![Keep an API token in the Vault (2)](../../../Picky/Resources/HubGuides/guide-vault-2-en.gif)

## 3

When a token set to notify is about to be used, a card appears in the top-right corner. When time is up, Picky attaches the token to the request on this Mac and sends it. The value never enters the conversation. Choose Cancel use to stop it, or Use now to skip the wait.

![Keep an API token in the Vault (3)](../../../Picky/Resources/HubGuides/guide-vault-3-en.gif)

## 4

For a token set to ask, a question appears in the conversation that wants to use it. Pick how long to allow it (Just this time by default), then choose Allow. Choose Deny, and it isn't used.

![Keep an API token in the Vault (4)](../../../Picky/Resources/HubGuides/guide-vault-4-en.png)
