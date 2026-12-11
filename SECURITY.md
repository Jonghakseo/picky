# Security Policy

## Reporting a vulnerability

Please report security vulnerabilities privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability** ([direct link](https://github.com/Jonghakseo/picky/security/advisories/new)).

Do not open a public issue or pull request, and do not post details in Picky's in-app feedback, for a vulnerability that has not been fixed yet.

A useful report includes:

- the Picky version (Get Info on Picky.app in Finder) and macOS version;
- what an attacker can do, and what they need first (local access, a paired phone, a crafted web page, and so on);
- steps to reproduce, or a proof of concept.

Leave out real tokens, passwords, and personal data; mask them in logs and screenshots.

## What to expect

- You will get a reply within 7 days.
- Fixes ship in the next Picky release through the built-in updater. Only the latest release is supported.
- Once a fix is out, the advisory is published, with credit to you if you want it.

## Scope

In scope: the Picky app, its local service (`picky-agentd` and the Host), the remote access gateway and phone web app, and the `picky.day` and `api.picky.day` services.

Out of scope: vulnerabilities in third-party software Picky depends on (report them upstream; tell us if Picky needs to update), and issues that need an attacker who already controls your Mac user account.

한국어로 신고해도 괜찮아요.
