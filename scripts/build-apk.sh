#!/usr/bin/env bash
# Builds the Postroom Android app (a Trusted Web Activity) with Bubblewrap.
# Used by .github/workflows/ci.yml (every time android/SHELL_VERSION, the icons or the
# web manifest change) and by .github/workflows/android.yml (by hand).
#
# Needs: ADDRESS, PACKAGE_ID, KEY_ALIAS, BUBBLEWRAP_KEYSTORE_PASSWORD, BUBBLEWRAP_KEY_PASSWORD,
# the keystore at twa/android.keystore, Java 17 and the Android SDK (both on GitHub's runners).
# Writes twa/app-release-signed.apk and twa/version.json.
set -euo pipefail

SHELL_VERSION=$(tr -dc '0-9' < android/SHELL_VERSION)
# 100 + the shell version, so it is always above the run numbers the first hand-made builds used.
VERSION_CODE=$((100 + SHELL_VERSION))
VERSION_NAME="2.${SHELL_VERSION}"
ADDRESS="${ADDRESS%/}"
HOST="${ADDRESS#https://}"; HOST="${HOST%%/*}"

case "$ADDRESS" in https://*) ;; *) echo "The address must start with https://" >&2; exit 1 ;; esac
printf '%s' "$HOST" | grep -Eq '^[A-Za-z0-9.-]+(:[0-9]+)?$' || { echo "Bad host: $HOST" >&2; exit 1; }
printf '%s' "$PACKAGE_ID" | grep -Eq '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' || { echo "Bad package id" >&2; exit 1; }
[ -f twa/android.keystore ] || { echo "twa/android.keystore is missing" >&2; exit 1; }

command -v bubblewrap > /dev/null || npm install --global @bubblewrap/cli@1 > /dev/null

mkdir -p ~/.bubblewrap
printf '{"jdkPath":"%s","androidSdkPath":"%s"}\n' "$JAVA_HOME" "$ANDROID_HOME" > ~/.bubblewrap/config.json
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses > /dev/null || true
# Bubblewrap looks for the SDK tools in tools/ or bin/, but the runner keeps them in cmdline-tools/latest.
if [ ! -e "$ANDROID_HOME/tools" ] && [ ! -e "$ANDROID_HOME/bin" ]; then
  sudo ln -s "$ANDROID_HOME/cmdline-tools/latest" "$ANDROID_HOME/tools"
fi
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "build-tools;36.1.0" > /dev/null

# The runner can't reach the tailnet, so the icons and manifest come from this repo through a local server.
(cd web/public && python3 -m http.server 8765 > /tmp/icons.log 2>&1 &)
for _ in $(seq 1 20); do curl -fs http://127.0.0.1:8765/icons/icon-512.png > /dev/null && break; sleep 0.5; done

ADDRESS="$ADDRESS" HOST="$HOST" VERSION_CODE="$VERSION_CODE" VERSION_NAME="$VERSION_NAME" node - <<'JS'
const fs = require("fs");
const icons = "http://127.0.0.1:8765/icons";
const e = process.env;
const shell = `shell=${e.VERSION_CODE}`;
const m = {
  packageId: e.PACKAGE_ID,
  host: e.HOST,
  name: "Postroom",
  launcherName: "Postroom",
  // The shell runs full screen itself, so the page never asks Chrome for it (that shows a toast each time).
  display: "fullscreen",
  orientation: "any",
  themeColor: "#F2F1EC",
  themeColorDark: "#0C0C11",
  navigationColor: "#F2F1EC",
  navigationColorDark: "#0C0C11",
  navigationDividerColor: "#F2F1EC",
  navigationDividerColorDark: "#0C0C11",
  backgroundColor: "#F2F1EC",
  enableNotifications: true,
  // The app tells the page which version of the Android shell it is, so the page can offer an update.
  startUrl: `/?source=twa&${shell}`,
  iconUrl: `${icons}/icon-512.png`,
  maskableIconUrl: `${icons}/maskable-512.png`,
  monochromeIconUrl: `${icons}/monochrome-512.png`,
  splashScreenFadeOutDuration: 300,
  signingKey: { path: "./android.keystore", alias: e.KEY_ALIAS },
  appVersionName: e.VERSION_NAME,
  appVersionCode: Number(e.VERSION_CODE),
  shortcuts: [
    { name: "Today", shortName: "Today", url: `/?source=shortcut&${shell}`, chosenIconUrl: `${icons}/shortcut-today.png` },
    { name: "Queue", shortName: "Queue", url: `/queue?source=shortcut&${shell}`, chosenIconUrl: `${icons}/shortcut-queue.png` },
    { name: "Post review", shortName: "Review", url: `/review?source=shortcut&${shell}`, chosenIconUrl: `${icons}/shortcut-review.png` },
  ],
  // Puts Postroom in Android's share sheet: a shared link or text opens /share?title=&text=&url=.
  shareTarget: { action: `${e.ADDRESS}/share`, method: "GET", params: { title: "title", text: "text", url: "url" } },
  generatorApp: "bubblewrap-cli",
  webManifestUrl: "http://127.0.0.1:8765/manifest.webmanifest",
  fallbackType: "customtabs",
  features: {},
  alphaDependencies: { enabled: false },
  enableSiteSettingsShortcut: true,
  isChromeOSOnly: false,
  isMetaQuest: false,
  fullScopeUrl: `${e.ADDRESS}/`,
  minSdkVersion: 24,
  fingerprints: [],
  additionalTrustedOrigins: [],
  retainedBundles: [],
};
fs.writeFileSync("twa/twa-manifest.json", JSON.stringify(m, null, 2));
fs.writeFileSync("twa/version.json", JSON.stringify({ versionCode: Number(e.VERSION_CODE), versionName: e.VERSION_NAME, builtAt: new Date().toISOString() }) + "\n");
JS

(cd twa && bubblewrap update --skipVersionUpgrade)

# Put Postroom's own first screen in front of the web app: it checks your server is reachable and turns
# Tailscale on when it isn't (android/ConnectActivity.java). Bubblewrap regenerates the project on every
# update, so this runs after the update and before the build.
ORIGIN="$ADDRESS" PACKAGE_ID="$PACKAGE_ID" VERSION_CODE="$VERSION_CODE" python3 - <<'PY'
import os, re, pathlib
pkg, origin, shell = os.environ["PACKAGE_ID"], os.environ["ORIGIN"], os.environ["VERSION_CODE"]
src = pathlib.Path("android/ConnectActivity.java").read_text()
src = src.replace("__PACKAGE__", pkg).replace("__ORIGIN__", origin).replace("__SHELL__", shell)
java_dir = pathlib.Path("twa/app/src/main/java") / pathlib.Path(*pkg.split("."))
if not (java_dir / "LauncherActivity.java").exists():
    raise SystemExit(f"LauncherActivity.java not found in {java_dir}")
(java_dir / "ConnectActivity.java").write_text(src)

mf = pathlib.Path("twa/app/src/main/AndroidManifest.xml")
xml = mf.read_text()
launcher = re.compile(
    r"\s*<intent-filter>\s*<action android:name=\"android\.intent\.action\.MAIN\"\s*/>\s*"
    r"<category android:name=\"android\.intent\.category\.LAUNCHER\"\s*/>\s*</intent-filter>")
if len(launcher.findall(xml)) != 1:
    raise SystemExit("expected exactly one launcher intent-filter in the manifest")
xml = launcher.sub("", xml)
connect = """
        <activity android:name=".ConnectActivity"
            android:label="@string/launcherName"
            android:exported="true"
            android:theme="@android:style/Theme.Material.NoActionBar"
            android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|uiMode">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="postroom" android:host="connect" />
            </intent-filter>
        </activity>
"""
xml = xml.replace('<activity android:name="LauncherActivity"', connect.lstrip("\n") + '        <activity android:name="LauncherActivity"', 1)
extra = ""
# POST_NOTIFICATIONS lets the connect screen ask for notifications with Android's own dialog (Android 13+).
for perm in ("android.permission.INTERNET", "android.permission.ACCESS_NETWORK_STATE", "android.permission.POST_NOTIFICATIONS"):
    if perm not in xml:
        extra += f'    <uses-permission android:name="{perm}"/>\n'
# Android 11+ only lets an app see Tailscale if it says so.
extra += '    <queries>\n        <package android:name="com.tailscale.ipn" />\n    </queries>\n'
xml = re.sub(r'(<manifest\b(?:[^>"]|"[^"]*")*>)', lambda m: m.group(1) + "\n" + extra, xml, count=1)
mf.write_text(xml)
print("Added the connect screen to", mf)
PY

(cd twa && bubblewrap build --skipPwaValidation)
ls -la twa/app-release-signed.apk twa/version.json
