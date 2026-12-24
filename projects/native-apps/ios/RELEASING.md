# Releasing Readplace for iOS via fastlane (CLI-only, no Xcode GUI)

Readplace is live on the App Store. Every build still reaches TestFlight first —
that is the internal-testing step, and it runs automatically — so this document
covers the whole path: **build and sign → TestFlight → App Store**. fastlane
drives `xcodebuild` under the hood; the Xcode GUI is never opened.

Jump to [Releasing to the App Store](#releasing-to-the-app-store) for the
public-release half. Everything before it is the build and TestFlight machinery
that half depends on.

## The command

```sh
cd projects/native-apps/ios
./scripts/fastlane.sh beta
```

`scripts/fastlane.sh` runs `bundle exec fastlane beta` with the repo's nix/devbox
toolchain scrubbed and `DEVELOPER_DIR` pointed at the real Xcode (the devbox shell
otherwise hijacks the linker and breaks device archiving).

The `beta` lane is **re-runnable end to end**: regenerate project → certs/profiles
(match) → manual signing for both targets → build App Store `.ipa` → upload to
TestFlight (internal only; no external distribution, no beta-review submission).

## What you must provide

### 1. Secrets — `fastlane/.env` (gitignored)

```sh
cp fastlane/.env.example fastlane/.env   # then fill it in
```

| Key | What | Where to get it |
|-----|------|-----------------|
| `ASC_KEY_ID` | App Store Connect API key ID | App Store Connect → Users and Access → Integrations → App Store Connect API |
| `ASC_ISSUER_ID` | Issuer ID (UUID) | Same page, above the key list |
| `ASC_KEY_PATH` | Path to the `.p8` private key | Downloaded once when you create the key |
| `TEAM_ID` | 10-char Apple Developer Team ID | developer.apple.com → Membership |
| `MATCH_GIT_URL` | Private git repo for encrypted certs/profiles | A repo you create (can be empty) |
| `MATCH_PASSWORD` | Passphrase match uses to encrypt that repo | You choose it |

Authentication is **API-key only** — no Apple ID login, no app-specific password.
The API key needs the **Admin** or **App Manager** role so match can create the
distribution certificate and profiles.

### 2. The `.p8` key file

Put it where `ASC_KEY_PATH` points (default `fastlane/secrets/AuthKey.p8`):

```sh
mkdir -p fastlane/secrets
cp ~/Downloads/AuthKey_XXXXXXXXXX.p8 fastlane/secrets/AuthKey.p8
```

`fastlane/secrets/`, `fastlane/.env`, and all `*.p8`/`*.cer`/`*.mobileprovision`
are gitignored.

### 3. A private git repo for match

Create an empty private repo (e.g. `git@github.com:<you>/readplace-certs.git`),
set `MATCH_GIT_URL` to it, and make sure this Mac can push to it (SSH key or token).
The first `beta` run populates it with the encrypted cert + profiles.

## One-time machine setup

```sh
# fastlane match encrypts certs with OpenSSL. macOS system Ruby links LibreSSL
# and fails ("couldn't set additional authenticated data"), so use the Homebrew
# Ruby (OpenSSL 3) — scripts/fastlane.sh expects it at /opt/homebrew/opt/ruby.
brew install ruby
cd projects/native-apps/ios
/opt/homebrew/opt/ruby/bin/bundle config set --local path vendor/bundle
/opt/homebrew/opt/ruby/bin/bundle install

# The iOS *platform support* (separate from the SDK) is required to archive.
# Install it from the CLI (no GUI). ~7.3 GB download + install; needs ~15 GB free:
xcodebuild -downloadPlatform iOS
```

> Verify the platform installed: `xcodebuild -showdestinations -project Readplace.xcodeproj -scheme Readplace`
> must list **Any iOS Device** without an "iOS … is not installed" error. Until it
> does, `build_app` cannot archive.

> **⚠️ Upload SDK gate.** App Store Connect rejects any build made with an SDK
> older than the current minimum (a 409 "SDK version issue" at `upload_to_testflight`).
> That minimum is the **iOS 26 SDK** until April 2027, and from April 2027 the
> **iOS 27 SDK (Xcode 27+)**
> ([Apple, 2026-09-09](https://developer.apple.com/news/?id=k1mtkt1k)); Apple warns
> with ITMS-90725 on every upload made with an older SDK. Archiving and
> signing succeed on older Xcode and produce a valid `.ipa`, but the *upload* will
> fail unless the active Xcode is current. Xcode 27 needs macOS Tahoe 26.6 or later.
> `scripts/fastlane.sh` auto-selects the newest of `/Applications/Xcode.app` and
> `/Applications/Xcode-*.app` (or export `DEVELOPER_DIR`) so the build uses the
> required SDK. Because the cert/profiles live in the match repo, you can also run
> `./scripts/fastlane.sh beta` unchanged on any other Mac (or CI) that already has
> Xcode 27.

## Steps that MUST be done by a human in the Apple web portals

The App Store Connect **API key cannot** create App Group identifiers, assign
capabilities to App IDs, or create the app record. Do these once at
[developer.apple.com](https://developer.apple.com/account/resources) and
[appstoreconnect.apple.com](https://appstoreconnect.apple.com) **before** the
first `beta` run, in this order:

1. **App Group** → Identifiers → App Groups → register `group.com.readplace`.
2. **App ID** `com.readplace` → register it → enable the **App Groups**
   capability → assign it to `group.com.readplace`.
3. **App ID** `com.readplace.ShareExtension` → same: register, enable
   App Groups, assign the same group.
4. **App Store Connect app record** → My Apps → **+** → New App, bundle id
   `com.readplace`, pick an SKU + primary language. (TestFlight upload
   requires the app to exist.)
5. **App Store Connect API key** → create one with **Admin** or **App Manager**
   role; download the `.p8` (one chance only).

If App Groups are not enabled/assigned on both App IDs first, match's profiles
won't include the app-group entitlement and signing/upload will fail.

### App icon — included

The app now carries a brand `AppIcon` asset catalog (navy serif ampersand + amber
marker dot) with a 1024×1024 marketing icon, regenerated by
`scripts/make-appicon.sh`. `actool` downsamples every device size from it. Note
that compiling the catalog needs the iOS platform/simulator runtime installed
(`xcodebuild -downloadPlatform iOS`) — the same prerequisite as archiving — so the
icon and the build come online together.

## Distributing a build to a beta tester

Once `./scripts/fastlane.sh beta` has uploaded a build (built with **Xcode 27+** —
see the upload SDK gate above) and it has finished **Processing**, hand it to a
tester. The single build carries both the app and `com.readplace.ShareExtension`.

**Recommended — one INTERNAL tester (no review):** internal testers need no Beta
App Review, so the build is installable the moment processing finishes (and the
lane already uploads internal-only).

1. **Users and Access → People → +** — add the tester's Apple Account email with
   role **Developer** (or Admin/App Manager/Marketing/Account Holder). The invite
   expires in 3 days; they must accept before they appear in the tester picker.
2. **Apps → Readplace → TestFlight → + next to "Internal Testing"** — create a
   group; optionally tick **Enable automatic distribution** so future uploads
   auto-attach (otherwise click **Add Builds** after each upload).
3. Group → **Invite Testers** → select the tester. Group → **Add Builds** → pick
   the processed build → fill **What to Test** → **Add**.
4. Up to 100 internal testers; managing them needs Account Holder/Admin/App Manager.

**Alternative — EXTERNAL tester / public link** (up to 10,000): needs **Test
Information** (Beta App Description + Feedback Email, plus a demo account if login
is required) and the **first build of a version must pass Beta App Review** (~24h).
Create the external group under **TestFlight**, add the build, invite by email.

**What the tester does:** install the **TestFlight** app → accept the invite (or
redeem the link) → **Install** Readplace → **open it once** (iOS won't register the
Share Extension until the host app has launched) → in Safari, **Share → Readplace**
saves the page. Builds expire **90 days** after upload; push a fresh build to renew.

## Giving a build its "What to Test" note

The `beta` lane uploads with `skip_waiting_for_build_processing`, so it cannot
carry a changelog: pilot only writes one once App Store Connect has created the
build's beta localizations. The note is therefore set afterwards, by the
`whats_new` lane — `bundle exec fastlane whats_new build:104`, or the
**Set iOS TestFlight What to Test** workflow from the Actions tab.

It reads `fastlane/metadata/en-US/release_notes.txt`, the same file the App Store
listing uses, so a tester and a shopper cannot be told two different stories —
which also means the note that lands is whatever is on the branch the workflow
runs from. Write that file from the git history since the previous build, not
from memory: the [iOS programming skill → Every release describes everything that changed since the one Apple last saw](../../../.claude/skills/ios-programming/SKILL.md#every-release-describes-everything-that-changed-since-the-one-apple-last-saw) gives the baseline and the two scopes of commits to read. By default it uploads no binary and submits nothing: `distribute_only` skips the
upload and `skip_submission` stops before pilot adds the build to a tester group
or files a beta review.

Three things about the lane are load-bearing rather than decorative:

- **`app_platform: "ios"` is passed explicitly.** pilot normally reads the
  platform out of the `.ipa` it just built; with no `.ipa` the option has no
  default and pilot prompts for it on stdin, which hangs a CI run to its job
  timeout.
- **`build_number` is passed alongside `app_version`.** Left out, pilot does not
  fail — it silently retargets the note onto whatever build was uploaded last.
- **An empty `release_notes.txt` is a hard error.** pilot writes the changelog
  only when it is non-empty and reports success either way, so a blank file would
  leave the previous build's note standing under a green run.

The lane waits for the build to finish processing before writing, and that wait
is unbounded: a build number that was never uploaded logs "Waiting for the build
to show up in the build list" every 30s until the job limit. Cancel the run and
re-dispatch with the right number.

The same workflow accepts **status** to read the recent App Store versions,
TestFlight builds, public groups, and the selected build's notes without changing
anything. Use it to confirm the uploaded build before preparing a release.

Select **external** to set the notes and submit that build for public TestFlight
review. It reuses the existing external groups with public links enabled, and
uses the listing description and the App Review contact/demo-account secrets for
the beta review information. It does not email testers. Without either option,
the workflow still only sets What to Test. The corresponding lane options are
`status:true` and `external:true`; status takes precedence when both are set.

## Publishing from CI (GitHub Actions)

`.github/workflows/publish-ios-testflight.yml` runs the same `beta` lane on a
**macOS runner with Xcode 27** (GitHub's `xcode-27` image), so you can ship without upgrading your Mac. Like
the chrome/firefox publish workflows it's a reusable workflow invoked by
`ci.yml`, and it **only runs when the app's shipping code changed** —
`ci.yml` sets `ios-affected` from a path diff over
`App/`, `Shared/`, `ShareExtension/`, and `project.yml` (so test/doc/CI/fastlane
changes never ship a build). It's also runnable manually from the **Actions** tab
(`Publish iOS to TestFlight` → *Run workflow*) for the first publish.

Each run derives a single **build counter** `<N>` (latest + 1) from the most
recent `ios-readplace@v*` git tag — the legacy `ios-readplace-poc@v*` tags are
also read, so the counter continues unbroken across the project rename — and
drives **both** version numbers from it: the **build number**
(`CFBundleVersion`) is `<N>`, and the **marketing
version** (`CFBundleShortVersionString`) is `<major.minor>.<N>`, where
`<major.minor>` is read from `MARKETING_VERSION` in `project.yml`. So with the
spec at `1.0`, TestFlight shows e.g. `1.0.47 (47)`, then `1.0.48 (48)`. The run
**tags the commit `ios-readplace@v<N>` to reserve the counter before the
irreversible upload**, then builds and uploads. Runs are serialized (a
`concurrency` group) so two runs can't claim the same counter.

The upload carries no **What to Test** note — the `beta` lane cannot write one
(see [Giving a build its "What to Test" note](#giving-a-build-its-what-to-test-note)).
Dispatch **Set iOS TestFlight What to Test** with the new build number once
processing finishes, or the build reaches testers with an empty note.

Bump the **minor** (e.g. to `1.1`) by editing `MARKETING_VERSION` in
`project.yml` in a normal PR. The **patch is the monotonic build counter and
never resets** (`CFBundleVersion` must always increase), so a later minor bump
yields `1.1.<current counter>` (e.g. `1.1.49`), not `1.1.0` — a per-minor patch
reset would need a different counter design.

### Required repository/`prod`-environment secrets

| Secret | Value |
|--------|-------|
| `ASC_KEY_ID` | App Store Connect API key id |
| `ASC_ISSUER_ID` | Issuer id (UUID) |
| `ASC_KEY_P8_BASE64` | The `.p8`, base64-encoded: `base64 -i AuthKey.p8 \| pbcopy` |
| `ASC_TEAM_ID` | 10-char Developer Team id |
| `MATCH_GIT_URL` | match repo URL — use the **HTTPS** form for CI |
| `MATCH_PASSWORD` | match encryption passphrase |
| `MATCH_GIT_BASIC_AUTHORIZATION` | base64 of `<user>:<PAT>` granting read access to the match repo |
| `TAG_PUSH_TOKEN` | fine-grained PAT (`Contents: read/write`) to push the version tag |

Until these are set the workflow **skips cleanly** (no red run). Once set, every
push that changes the app's shipping code builds and uploads a new internal
TestFlight build automatically.

## Releasing to the App Store

TestFlight ships automatically (above); a full App Store release adds the
listing and a deliberate human submission. The moving parts:

1. **Listing metadata** lives in `fastlane/metadata/` — including the App
   Review notes (`review_information/notes.txt`) and the primary category. The
   `release` lane pushes it to App Store Connect as a **draft**: run
   `bundle exec fastlane release` locally (same `fastlane/.env` as `beta`) or
   trigger **Publish iOS App Store metadata** from the Actions tab (same `prod`
   environment secrets; no Mac needed). It never uploads a binary or submits for
   review. Pass `build:<n>` (lane) or fill the **build** input (Actions) to
   create the `<major.minor>.<build>` version record when nothing is in
   *Prepare for Submission*; without it the lane edits the open draft.
   Before pushing, rewrite the review notes' "CHANGES IN" block and the release
   notes from every commit since the last build App Review saw, including server
   changes the app shows without a new binary (Guidelines 2.3.1(a) and 2.5.19).
   The [iOS programming skill → Every release describes everything that changed since the one Apple last saw](../../../.claude/skills/ios-programming/SKILL.md#every-release-describes-everything-that-changed-since-the-one-apple-last-saw) has the procedure.
2. **Screenshots** live under `fastlane/screenshots/en-US/` (1290×2796, which
   deliver files into the iPhone **6.7″** set — this fastlane has no 6.9″
   display type; the app is iPhone-only so no iPad set). Push them with
   `bundle exec fastlane release screenshots:true` (or tick the checkbox on the
   Actions run) — `overwrite_screenshots` replaces whatever is in App Store
   Connect. The lane then reads the listing back and fails unless it matches the
   committed files exactly: deliver mistakes App Store Connect's processing
   delay for a failed upload and re-uploads every file without removing the
   copies already in flight, which is how 1.0.67 was approved showing all four
   screenshots twice. Duplicates found are deleted and re-verified; a red run
   means the listing does **not** match git and is safe to re-dispatch.
   Screenshots on a released version cannot be edited, so correcting them means
   a new version and another review pass.
   PNGs must be **opaque RGB — no alpha channel**. `simctl` captures RGBA, and
   App Store Connect's media pipeline never finishes processing a PNG that
   carries alpha: the upload succeeds, processing hangs, and deliver loops on
   "screenshots missing" until its retries run out. Flatten before committing,
   e.g.
   `python3 -c "from PIL import Image; im = Image.open('shot.png').convert('RGB'); im.save('shot.png')"`.

   Nothing in CI compares the committed PNGs against the build — `verify_screenshots!`
   only proves App Store Connect matches git — so a UI change silently leaves the
   listing showing an app that no longer exists. Recapture whenever the screens in
   frame change. The capture that produced the current set: create an **iPhone 15
   Pro Max on the newest iOS runtime** (`simctl create`; a 16/17 Pro Max captures
   1320×2868, the 6.9″ size this fastlane cannot file), `simctl ui … appearance
   light`, `simctl status_bar … override --time 9:41`, run the app against a local
   `dist/e2e/e2e-server.main.js` seeded through `/e2e/seed-crawled-article`, and
   sign it in without a UI login in exactly this order: **shut the device down**,
   write `oauth.accessToken`/`oauth.refreshToken` into the App Group plist, **boot**,
   `simctl keychain <device> reset`, then launch. Both halves are load-bearing: a
   booted `cfprefsd` flushes its cached copy back over a plist edited behind it, and
   the token migration only runs when the Keychain holds none, so a previous run's
   dead token otherwise wins and the app opens on the sign-in screen. The red
   callouts are `#FF3B30` at a 16px stroke.
3. **App Review contact + demo account** ride the same push, from `prod`
   environment secrets (never git — they are PII/credentials):
   `ASC_REVIEW_FIRST_NAME`, `ASC_REVIEW_LAST_NAME`, `ASC_REVIEW_EMAIL`,
   `ASC_REVIEW_PHONE` (format `+<country> <number>`), and optionally
   `ASC_REVIEW_DEMO_USER` / `ASC_REVIEW_DEMO_PASSWORD`. All four contact
   fields are required by App Store Connect to *create* the review detail;
   until they exist (as secrets, or entered once by hand in ASC), a push that
   includes review notes fails with "missing a required attribute
   contactFirstName".
4. **Manual, in App Store Connect** — the one-time listing setup no API
   covers: complete the **App Privacy** labels (keep them consistent with
   `Shared/PrivacyInfo.xcprivacy`: email address, user ID, browsing history,
   audio data, photos or videos, and other user content (the books, audio and
   video a reader shares) — all linked, **none tracking**, and the app-level tracking question answered
   No; there is no official API for the privacy label, and fastlane's
   `upload_app_privacy_details_to_app_store` needs an Apple ID web session,
   not the API key), **age rating**, **pricing & availability**, the
   content-rights question (the reader displays user-saved third-party
   articles), and the release option. Replies to App Review rejections
   (Resolution Center) are also UI-only — no API exists.
5. **Submitting** runs through the fastlane `resubmit` lane: trigger **Submit
   iOS build for App Review** from the Actions tab with the build number, or
   run `bundle exec fastlane resubmit build:<n>` locally. It sets the version
   record's string to the required `<major.minor>.<build>`, attaches the
   build, pushes the metadata draft, and submits — reusing the still-open
   review submission after a rejection (a rejection leaves it in
   UNRESOLVED_ISSUES and App Store Connect refuses a second one). It refuses to
   submit while the listing's screenshots differ from `fastlane/screenshots/`,
   since a new version inherits the released one's — do step 2 first. Submission
   stays a deliberate human act: the workflow is dispatch-only and nothing on
   the push pipeline calls the lane.
6. **The website's link to the listing** is derived from one datum: the
   `appleAppId` on the iPhone entry in
   `src/packages/supported-clients/src/supported-clients.ts`. The install page,
   the web manifest's `related_applications`, the homepage's `sameAs`, and
   Safari's Smart App Banner all read it from there, so a new app record is a
   one-line change plus its pinned test.
