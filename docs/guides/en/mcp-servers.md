---
id: mcp-servers
kind: guide
level: advanced
publishedOn: 2026-10-12
order: 21
---

# Connect an MCP server

Add an MCP server and choose whether only the main agent can use it.

## 1

In Hub, open Integrations and press Add server under MCP servers. On Ask Picky, name the service or paste a link to its setup guide, and Picky drafts the settings for you to review; you enter secrets such as tokens yourself. If you already have the settings, use Enter JSON to add one server entry and a name, or paste a whole mcpServers block from another app.

![Connect an MCP server (1)](../../../Picky/Resources/HubGuides/guide-mcp-servers-1-en.gif)

## 2

Check the new server's connection state. If it says “Sign-in required”, choose “Sign in” and approve access in your browser. If the connection fails, read the error on the server's row; Details shows the original message. In the ⋯ menu, set Available to → Main agent only to keep Pickles from using this server. Changes apply automatically, after any in-progress reply or background task finishes.

![Connect an MCP server (2)](../../../Picky/Resources/HubGuides/guide-mcp-servers-2-en.png)
