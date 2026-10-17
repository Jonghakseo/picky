<p align="center">
  <img src="./assets/picky-header-logo.svg" alt="Picky" width="240" />
</p>

<p align="center">
  <a href="https://picky.day">
    <img src="https://img.shields.io/badge/Download-macOS-000?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS" />
  </a>
</p>

# Picky

<p align="center">
  <a href="./README.ko.md">한국어</a>
</p>

**Hand off work from the app you're in. Keep going.**

Picky is your AI team on Mac. Speak or type a request, include what you're looking at, and keep working while longer tasks run.

<p align="center">
  <img src="./assets/screenshots/en/01-hero.jpg" alt="Picky beside a browser window: a Pickle conversation card fixing failing login tests, the Picky Dock listing six Pickles, and a cursor reply saying the work was handed to a Pickle" width="880" />
</p>

Ask about the page you're reading, research a question, or work on files without first moving everything into a chat window. Your request can include the current app and window, browser URL, selected text, screenshots, and working directory, depending on permissions and screen-context settings. You can mark the exact part of the screen you mean.

Quick questions get a direct reply; multi-step work can run in the background while you continue. For work you want to follow separately, ask for a **Pickle**, a dedicated work conversation. Keep multiple Pickles in the Picky Dock, check their progress and results, and return to the same conversation to give direction or stop a task. For product code work, you can choose whether to hand it to a Pickle.

## A quick tour

[Step-by-step guides with GIFs and screenshots](docs/guides/en/README.md), from first use to advanced workflows. These are the same guides included in Picky Hub.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/02-voice.jpg" alt="Picky showing a spoken request beside the cursor during Push-to-Talk" />
      <p><b>Speak without switching apps.</b> Hold the Push-to-Talk shortcut (Control + Option by default), say what you need, and release to send.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/03-annotate.jpg" alt="Answers land right on your screen: original text on a web page is boxed and linked to numbered translation cards" />
      <p><b>Answers on the screen.</b> Read a translation or explanation beside the original text, with numbered cards showing what each answer refers to.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/04-pickles.jpg" alt="Hand long work to a Pickle: the Picky Dock shows running, waiting, done, and failed Pickles, including a group" />
      <p><b>Let a Pickle work while you keep going.</b> Check the Dock to see what is running, what needs your input, and what finished or failed.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/05-conversation.jpg" alt="Follow the work in one card: a Pickle conversation with replies, tool activity, the current step, and the composer" />
      <p><b>Check progress and give the next instruction.</b> Read replies, inspect tool activity, and send a follow-up in the same conversation.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/06-quick-input.jpg" alt="Can't talk? Tap Control twice: a Quick Input text box opens beside the cursor" />
      <p><b>Type when you can't talk.</b> Open Quick Input (double-tap Control by default) and write your request beside the cursor. The same screen-context settings apply.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/07-hub.jpg" alt="Look back on your work in the Hub: the Statistics page with a streak, a daily activity grid, and peak hours" />
      <p><b>Look back on your work in the Hub.</b> Review your work history and AI usage, and manage plugins, web access, and settings in one window.</p>
    </td>
  </tr>
</table>

## Keep the same work moving from your phone

<p align="center">
  <img src="./assets/screenshots/en/08-phone.jpg" alt="Away from your desk? Pick up on your phone: the phone web app lists Pickles in groups with their status and shows a staging deploy waiting for approval" width="880" />
</p>

The optional phone web app lets you check progress, answer questions, and send instructions to the same Picky and Pickle conversations while away from your Mac. Work continues to run on the Mac.

Enable **Web access** in the Hub and pair your phone over your own Tailscale or Cloudflare connection. Web access is off by default, requires Picky to be running and the Mac awake, and uses no Picky-operated server. See [phone setup and usage](docs/user-manual.md#15-web-access-this-macs-browser-and-your-phone).

## Getting started

Download Picky from [picky.day](https://picky.day). You need a Mac with Apple Silicon running macOS 14.2 or later; Intel Macs are not supported.

On first launch, follow the setup checklist for macOS permissions and connect a supported AI account or configure a model. Then ask about something on your screen by voice or text. See the [User Manual](docs/user-manual.md) for setup and usage.

## Permissions

Picky uses Microphone access for voice input, Accessibility for global shortcuts and interactions, and Screen Recording and Screen Content for screenshots and screen context. Apple Speech transcription requests Speech Recognition permission when used. While screen annotations are displayed, Picky may sample the screen to detect changes.

## How Picky runs

Picky includes the Pi agent runtime, so you do not need to install Pi separately. Tasks run on your Mac, and the app gives you access to their conversations, progress, tool activity, and results.

The Picky app sends no separate telemetry. Local execution does not mean models run offline. Your chosen AI and voice providers and tools may send data over the network and require sign-in or payment. See the [privacy notice](https://picky.day/privacy/) for details.

## License

Picky is proprietary software; see [LICENSE](LICENSE). Versions published before 2026-10-17 were released under the Apache License 2.0.

- Inspired by [Clicky](https://github.com/farzaa/clicky).
- Inspired by [Pi](https://github.com/earendil-works/pi).
