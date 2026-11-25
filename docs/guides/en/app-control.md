---
id: app-control
kind: guide
level: intermediate
publishedOn: 2026-10-31
order: 26
---

# Have Picky operate other apps

Ask for something done in another app, and Picky clicks and types in it while you keep working.

## 1

Ask out loud or in writing for something to be done in another app. Even work with several steps, like filling in a sign-up form, Picky does by clicking and typing in that app itself. It doesn't bring the app forward or move your pointer, so you can keep working in other apps.

![Have Picky operate other apps (1)](../../../Picky/Resources/HubGuides/guide-app-control-1-en.gif)

## 2

While it works, the chip beside the cursor names the app, such as “Operating Safari”. Before each click or typing, a blue ring marks the spot and Picky's cursor flies over to press it. A ripple spreads when the step works; the cursor shakes its head when it doesn't.

![Have Picky operate other apps (2)](../../../Picky/Resources/HubGuides/guide-app-control-2-en.gif)

## 3

The window Picky operates gets a blue border, and the tag on its top edge says who is at work: the main agent's saved name (Picky by default) or the Pickle's title.

![Have Picky operate other apps (3)](../../../Picky/Resources/HubGuides/guide-app-control-3-en.png)

## 4

Picky doesn't ask before each step. Only on a step it decides needs your OK, such as submitting a form, it asks “Continue with this step?” Pick “Continue” and click “Submit” to run it. Picking “Cancel”, closing the question with “Skip”, or no answer for about two minutes all mean no. When the work ends, the border and the chip go away.

![Have Picky operate other apps (4)](../../../Picky/Resources/HubGuides/guide-app-control-4-en.gif)

## 5

Click in the window Picky is operating, or type while that app is in front, and Picky stops before its next step. Clicking and typing in other apps doesn't stop it. To stop the work yourself, click “Stop” at the top of the screen or press Escape twice quickly. If a Pickle is operating, stop that Pickle.

![Have Picky operate other apps (5)](../../../Picky/Resources/HubGuides/guide-app-control-5-en.gif)

## 6

Chrome pages are operated in your own Chrome, signed in as you are. Turn on remote debugging at chrome://inspect/#remote-debugging; if it is off, Picky opens that page for you. When Chrome asks whether to allow the connection, Picky presses Allow after a 5-second countdown by default, and you can stop it. To wait a different time or deny instead, change “Auto-allow or deny Chrome connections” in the Operate apps settings. The window showing the tab Picky acted on gets the same border for a few seconds. When it works in a tab you aren't looking at, there's no border and the chip says “Operating a background Google Chrome tab”.

![Have Picky operate other apps (6)](../../../Picky/Resources/HubGuides/guide-app-control-6-en.gif)

## 7

Operating apps needs Accessibility access. To find what to press, Picky reads the app's window or the page as text, such as button names and field contents, and sends it to your AI service. Add apps Picky must not touch to “Apps Picky won't operate” under Hub → Settings → Advanced and diagnostics → Operate apps; Picky then refuses even requests that only read them. Terminals, password managers, and similar apps are always left alone. To turn app control off, switch off “Operate apps” under Pi runtime → Built-in tools, also in Advanced and diagnostics. For Pickles to operate apps too, install the “Picky app control skill” and the “Picky Chrome skill” from Hub → Plugins → Skills.

![Have Picky operate other apps (7)](../../../Picky/Resources/HubGuides/guide-app-control-7-en.png)
