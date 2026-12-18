# Postroom on your phone

Postroom installs on an Android phone as an app: its own icon, its own window with no address bar, notifications with
Approve and Open buttons, and a layout that fits the screen. On a regular phone (or a foldable's cover screen) you get
one column with tabs at the bottom. On a wide screen, such as a foldable opened up or a tablet, you get two panes side
by side (the story deck next to the story, the queue next to the post, the previews next to the editor) with a slim
rail on the left. On a foldable half open like a book or a laptop, the panes split at the hinge.

There are two ways to get it:

1. **Install from Chrome** (recommended, 5 minutes). Updates arrive by themselves every time the container is updated.
2. **An Android APK** built by GitHub Actions (optional). The same app, but listed as a normal Android app. Only worth it
   if you want it in the app drawer as an APK rather than a Chrome-installed app.

Both need Postroom on an **HTTPS** address. Phones refuse to install sites or send notifications on plain `http://`.
The steps below use Tailscale for that. A public address through a Cloudflare Tunnel works too (see
[SETUP.md](SETUP.md), "A web address through Cloudflare"); if you use that, skip Step 1 and use your own address
wherever this page says `https://your-server.your-tailnet.ts.net`.

## Step 1: give Postroom an HTTPS address with Tailscale

If your phone and your server are both on your tailnet, Tailscale can put a proper HTTPS certificate in front of
Postroom, visible only to your own devices.

1. In the Tailscale admin console (login.tailscale.com), open **DNS** and make sure **MagicDNS** and
   **HTTPS Certificates** are both turned on.
2. On your server, open a terminal and check nothing else uses HTTPS there yet:

   ```
   tailscale serve status
   ```

3. Then run:

   ```
   tailscale serve --bg 8085
   ```

   This forwards `https://your-server.your-tailnet.ts.net` to Postroom on port 8085 and keeps running after reboots.
   The first visit can take a few seconds while Tailscale gets the certificate.

   If `serve status` showed something already on HTTPS, use another port instead:
   `tailscale serve --bg --https=8443 8085`, and your address becomes `https://your-server.your-tailnet.ts.net:8443`.

4. On your laptop, open `https://your-server.your-tailnet.ts.net` and log in to check it works.

This address only works on devices signed in to your tailnet, so keep the Tailscale app connected on the phone.
`http://your-server:8085` keeps working on your home network as before.

To undo it later: `tailscale serve --https=443 off`.

## Step 2: install it on the phone

1. On the phone, open Chrome and go to `https://your-server.your-tailnet.ts.net`. Log in.
2. Tap Chrome's menu (the three dots) and choose **Install app** (or **Add to home screen**, then **Install**).
   Postroom also offers this itself: a small card on Today on a phone-sized screen, and **Install Postroom** in
   **Settings > Phone app**.
3. Open Postroom from its new icon. It opens in its own window.
4. Long press the icon for shortcuts straight to Today, Queue and Post review.

## Step 3: turn on notifications

1. In the app, open **Settings > Phone app**.
2. Turn on **Notifications on this device** and allow them when Android asks.
3. Tap **Send test**. A notification should arrive within a few seconds.

What you get, each with its own switch per device:

| Notification | When |
|---|---|
| Morning shortlist | The day's stories are ready to pick |
| Ready to review | A post waits for you. **Approve** opens it at the approve panel, **Open** opens the post |
| Publishing results | What went out, with links |
| Failures | A step or a platform failed |
| Account tokens | A login is expiring or has expired |
| Newsletter | The weekly issue is ready |
| Other updates | Auto picks and new writing rules |

Quiet hours (22:00 to 07:00 by default, in the time zone set by `TZ` in `.env`) hold everything back except failures,
if you leave **Let failures through** on. Telegram keeps working exactly as before; the phone gets the same news.

The app icon shows a badge with how many things wait for you. Every device you turn on is listed under
**Devices** in the same section, where you can rename it, pick its notifications, send it a test or remove it.

Notification keys: Postroom makes its own on first start and keeps them encrypted with `APP_SECRET`. There is nothing
to sign up for. If you ever change `APP_SECRET`, turn notifications off and on again on each phone.

### Full screen

The app keeps the Android status bar (clock, battery) at the top, like most apps. If you want it to fill the whole
screen, turn on **Full screen** in **Settings > Phone app**. Swipe from the edge to see the system bars again.

### If something does not work

- **No Install option**: check the address starts with `https://` and that you are in Chrome, not another browser.
- **No notifications**: Android Settings > Apps > Postroom (or Chrome) > Notifications must be on. Battery savers
  (on Samsung, "Sleeping apps") can delay them, so keep Postroom (or Chrome) off that list.
- **Old screens after an update**: the app shows "New version ready, tap to reload". Tap it.
- **Logged out on the http address after setting `PUBLIC_URL` to an https address**: the login cookie then only works
  on https, so use the https address everywhere.

## Optional: build an Android APK

This wraps the same app in an APK (a Trusted Web Activity). It still loads Postroom from your server, so you still need
Steps 1 and 3; Step 2 is replaced by installing the APK. You need your own fork of the repo on GitHub, because the
build runs in GitHub Actions with your signing key.

### 1. Make a signing key (once)

On any computer with Java installed:

```
keytool -genkeypair -v -keystore postroom.keystore -alias postroom -keyalg RSA -keysize 2048 -validity 10000
```

Pick a password and remember it. Keep `postroom.keystore` safe: updates to the app must be signed with the same key.
Then turn it into text for GitHub:

```
base64 -w0 postroom.keystore > postroom.keystore.txt
```

(On macOS: `base64 -i postroom.keystore -o postroom.keystore.txt`.)

### 2. Add four repository secrets

In your GitHub repo: **Settings > Secrets and variables > Actions > New repository secret**:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | The contents of `postroom.keystore.txt` |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore password |
| `ANDROID_KEY_ALIAS` | `postroom` (or the alias you chose) |
| `ANDROID_KEY_PASSWORD` | The key password (the same as the keystore password unless you set another) |

Then delete `postroom.keystore.txt` from your computer.

For the automatic builds on every push (see "Updates" below), also add two repository **variables** on the same
screen's Variables tab: `POSTROOM_ADDRESS` (your HTTPS address, for example `https://your-server.your-tailnet.ts.net`)
and, if you changed it, `ANDROID_PACKAGE_ID` (defaults to `com.example.postroom`). The package id must match
`ANDROID_PACKAGE_ID` in Postroom's `.env`. If you publish your own build, pick a package id of your own.

### 3. Build it

**Actions > Android app > Run workflow**. Set the address to your HTTPS address (for example
`https://your-server.your-tailnet.ts.net`, or the `:8443` one from Step 1) and press **Run workflow**. After a few
minutes the run page has:

- a **postroom-android** download with `app-release-signed.apk`, and
- an `ANDROID_CERT_SHA256=...` line in the summary.

If the secrets are missing the run stops straight away and says which ones to add.

### 4. Let the app open without an address bar

Copy the `ANDROID_CERT_SHA256=...` line into Postroom's `.env` on your server and restart:

```
docker compose up -d
```

Postroom then serves `/.well-known/assetlinks.json`, which proves to Android that the APK and the site belong
together. Without it the app still works, but shows a thin address bar at the top.

### 5. Install

Copy the APK to the phone (or download it there from GitHub), open it, and allow installing from that source when
asked. Turn notifications on as in Step 3: the APK passes Postroom's notifications through as its own.

### 6. Updates

Screens and features update by themselves: the APK loads Postroom from your server, so a new container means a new app.
When a page changes while it is open, the app shows "New version ready, tap to reload".

The APK itself (its icon, name, shortcuts and full screen setup) only changes when `android/SHELL_VERSION` is raised.
Every push to `main` then builds a new APK into the container image, at `/app/postroom.apk`. Once your server runs
that image, the app shows "New app version, tap to install". Tap it, then **Install** when Android asks. It installs
over the old one because it is signed with the same key, so nothing is lost. Android always asks for that one tap
when an app comes from outside the Play Store.

If your server builds Postroom from source rather than pulling the image, CI also keeps the signed APK on the
`android-app` branch. Run `scripts/fetch-apk.sh` in your checkout before `docker compose build` and the build serves it.

You can also download the APK at any time from `https://<your address>/app/postroom.apk`.

To build the APK on your own machine instead of in GitHub Actions, `scripts/build-apk.sh` is the same build the
workflows run; read the top of the script for the tools and settings it needs.

### 7. Tailscale, at home and away

The Android app opens with a short check before Postroom appears:

- If your server answers straight away, Postroom opens with no screen in between.
- If it doesn't, the app asks Tailscale to connect (Tailscale's own "connect" action, sent straight to its
  receiver so it reaches Tailscale even after it was swiped away) and shows each step: this network, Tailscale,
  your server. Postroom opens by itself as soon as the server answers.
- Tailscale sometimes ignores that ask while its app is asleep. If it hasn't connected after 6 seconds, the app
  opens Tailscale for a moment to wake it, asks again, and comes back to Postroom on its own.
- The first time it opens on Android 13 or later, the app asks for notifications with Android's own dialog,
  and it tells the page whether Android allows them, so **Settings > Phone app** can say what is really off.
- If Tailscale needs a sign-in or Android asks to allow the VPN, Tailscale opens. Come back and the app
  carries on.
- If the server still doesn't answer, the screen says why and offers **Open Tailscale**, **Try again** or
  **Open anyway**.

If the connection drops while Postroom is open, a "Can't reach your server" bar appears at the top. In the app,
**Reconnect** runs the same check and returns to the page you were on. The bar goes away by itself once
the server answers.

At home, Tailscale connects the phone to your server directly over your Wi-Fi, so traffic stays in the house.
To skip even the connect step, turn on **Always-on VPN** for Tailscale in Android's VPN settings (on Samsung phones:
**Settings > Connections > More connection settings > VPN**).
