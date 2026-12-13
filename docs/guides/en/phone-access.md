---
id: phone-access
kind: guide
level: advanced
publishedOn: 2026-10-12
order: 23
---

# Continue on your phone

Turn on the web app in Remote access and pair your phone to continue the same conversations you see on your Mac. The Mac must be awake with Picky running.

## 1

In Remote access in Hub, turn on “Use the web app” and, under “From other devices”, choose “How your phone connects”. For Tailscale Serve, connect the Mac and phone to the same tailnet and choose “Turn Serve on” on the Mac. For Cloudflare Tunnel, choose “My domain” and enter the address of a tunnel you run, or install cloudflared and choose “Temporary address”. A temporary address needs no Cloudflare account. “Prevent sleep” stops the Mac from sleeping on its own, but closing the lid still puts it to sleep.

![The Remote access settings in Hub](../../../Picky/Resources/HubGuides/guide-phone-access-1-en.png)

## 2

A paired device can open this Mac's Pickles and main conversation, send instructions, and run work that includes shell commands. Pair only devices you trust. Choose “Connect a device”, open the displayed address in your phone browser, and add it to the Home Screen. Open that app to scan the QR code or enter the pairing code. The same sheet on the Mac then asks “Connect this device?”; check that it shows the number your phone shows and click “Connect”. One code pairs one device; create a new code if it expires. If you only use Tailscale, “Connect on trusted networks without confirming” skips this step; leave it off on a tailnet you share with others or if you share this Mac. Vault’s “Always allow” is chosen on the Mac, unless you turn on “Allow “Always allow” for Vault from phones and browsers”; then whoever has a paired device can let Picky use that credential without asking again, so turn it on only if you need it.

![The Hub screen showing the Connect a device button and the list of paired devices](../../../Picky/Resources/HubGuides/guide-phone-access-2-en.png)

## 3

Open a Pickle from the list on your paired phone to continue the same conversation you see on the Mac. For a question such as “Include travel costs in the comparison?”, choose an option in the question itself. Revoke devices you no longer use from the Paired devices list on the Mac. A device unused for 90 days while remote access is on is disconnected automatically; time the Mac was off or remote access was off does not count (no device is disconnected right after an update), the list shows the days left within 14 days, and a disconnected phone says why when you open it. If Chrome on Android hides a Picky notification as “Possible spam”, tap “Show notification” on it, then choose “Always allow”. If you lose a phone, choose Lock remote access in another paired device's settings, or send `/lock` in Telegram. Every phone and browser is cut off at once, and Telegram keeps working. Only the Mac can turn it back on: at the top of Remote access in the Hub, revoke the lost device first, then click Turn back on, and the other devices carry on without pairing again. Recent activity on the same page shows each device's history and marks addresses it hadn't used before. In the rare case the Hub can't turn it back on, turn remote access (web and Telegram) off, delete `~/Library/Application Support/Picky/Remote/remote-lock.json`, and turn it on again. A temporary address changes when the tunnel opens again, so add the new address to the Home Screen and pair again.

![The Pickle list and a quote-comparison question, “Include travel costs in the comparison?”, with Include and Exclude options](../../../Picky/Resources/HubGuides/native-guide-phone-access-3-en.png)
