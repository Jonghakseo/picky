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

**“Where do I click?”**

Picky is a Mac app for asking about what is on your screen. Stuck on a busy screen? Mark what you mean and ask by voice or text. Read the answer next to the spot you need.

<p align="center">
  <img src="./assets/screenshots/en/01-hero.jpg" alt="“Where do I click?” Picky marks Pivot table in a spreadsheet menu with a numbered card and replies beside the cursor" width="880" />
</p>

“Where do I click to see total sales by client?” Ask what you are actually stuck on. Screen context goes with your request according to your permissions and settings.

Hand off longer work, such as comparing documents, while you continue. Ask for a **Pickle** when you want a separate work conversation. Check its progress from the Dock, add instructions, or stop it in the same conversation. For product code work, you can choose whether to hand it to a Pickle.

## A quick tour

Illustrative screens use sample data. The spreadsheet is a mockup.

[Step-by-step guides with GIFs and screenshots](docs/guides/en/README.md), from first use to advanced workflows. These are the same guides included in Picky Hub.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/02-voice.jpg" alt="“Ask right on a busy screen” A voice question asking where to click to group a sales sheet by client" />
      <p><b>Ask right on a busy screen.</b> Hold the Push-to-Talk shortcut (Control + Option by default), speak, and release to send. Screen context depends on permissions and settings.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/03-annotate.jpg" alt="“Answers on the screen” A numbered card next to Pivot table in the Insert menu, with a reply beside the cursor" />
      <p><b>Answers on the screen.</b> A numbered card attaches beside the menu item to click, and a bubble beside the cursor explains the next step. You do the clicking.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/04-pickles.jpg" alt="“Let the research run. Keep writing.” A quote-comparison Pickle runs in the Dock while shoot notes stay open" />
      <p><b>Let the research run. Keep writing.</b> Ask for a Pickle to compare the extra costs in two quotes. Keep writing your shoot notes while the job runs in the Dock.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/05-conversation.jpg" alt="“Include this condition too.” A request in the same quote conversation to compare totals for two revisions" />
      <p><b>“Include this condition too.”</b> “Compare the total for two revisions.” Add a missing condition in the same conversation.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/06-quick-input.jpg" alt="“Type when you can’t talk” Quick Input beside the cursor over a sales sheet, asking how to see total sales by client" />
      <p><b>Type when you can’t talk.</b> Open Quick Input (double-tap Control by default) and type your question beside the cursor. Screen context depends on permissions and settings.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/en/07-hub.jpg" alt="“Settings and AI usage” The production Hub Statistics page and settings sidebar" />
      <p><b>Settings and AI usage.</b> Review work history and AI usage, and manage plugins, web access, and settings in one window.</p>
    </td>
  </tr>
</table>

## Answer a waiting question from your phone

<p align="center">
  <img src="./assets/screenshots/en/08-phone.jpg" alt="“Answer a waiting question from your phone” The phone task list and a question asking whether to include travel costs" width="880" />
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
