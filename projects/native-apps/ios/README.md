# Readplace iOS

An iPhone app that behaves like the Readplace **browser
extension**: it lists your saved links and lets you save new ones by **sharing a
URL to it** from any app. When you share a link, the app renders the page in a
hidden `WKWebView` first and uploads the **captured content** (the rendered HTML,
or a shared PDF's bytes — not just the URL) via the server's `save-content` Siren
action — exactly what the extension does.

It lives under `projects/` as an nx project
(`ios`). It builds with its own Swift/fastlane toolchain rather
than pnpm, and its app code touches no other project. It authenticates with its
own public OAuth client (`ios-app`), registered server-side in
`built-in-clients.ts`, and otherwise reuses the existing Siren API.

---

## ⚡ Quickstart — get it on your iPhone

Everything runs on **your Mac** (the iOS SDK only comes with Xcode, so there's no
way around installing it once). One-time setup, then one command, then install.

**One-time setup (≈30 min, free):**

1. Install **Xcode** from the Mac App Store. Open it once and let it finish
   ("Install additional components"). This gives you the iOS SDK.
2. Install **Homebrew** (https://brew.sh) if you don't have it, then:
   ```sh
   brew install xcodegen
   ```

**The command — build the app (run in this folder):**

```sh
cd projects/native-apps/ios
make ipa
```

That produces `build/Readplace-unsigned.ipa` (the app + its share extension).

**Put it on your iPhone (no paid account needed):**

3. Install **Sideloadly** (https://sideloadly.io) on your Mac and open it.
4. Plug your iPhone in with a cable and tap **Trust** on the phone.
5. In Sideloadly: drag in `build/Readplace-unsigned.ipa`, type your normal
   **Apple ID**, click **Start**. It signs the app with your Apple ID and
   installs it. (If 2FA asks, you may need an app-specific password from
   appleid.apple.com.)
6. On the iPhone: **Settings → General → VPN & Device Management →** tap your
   Apple ID → **Trust**.
7. Open **Readplace**, tap **Login** (the build targets `https://readplace.com`),
   and to save a page tap **Share → Readplace** from Safari.

> The free signature lasts **7 days**; re-run `make ipa` and re-install in
> Sideloadly to renew. Prefer an all-GUI route with no extra app? See
> *"Alternative: build & run from Xcode"* below — Xcode's **Run** button does the
> signing and install for you.

---

## What it does

- **Sign in** with OAuth 2.0 + PKCE against `https://readplace.com`, using the
  app's own public client (`ios-app`). The authorize page opens
  **inside the app** via the same flow as **Sign up** (below), carrying
  `screen_hint=login` so a logged-out user lands on the web `/login` page and
  returns authenticated without ever leaving Readplace.
- **Sign up** by opening `/oauth/authorize` in an `ASWebAuthenticationSession` —
  Apple's in-app auth browser, which recognises the `readplace` callback scheme
  and captures the `readplace://oauth-callback` redirect itself. The user is never
  handed to Safari or Chrome; App Store review rejects that under Guideline 4.
  The session shares Safari's cookie jar, so a user already signed in there passes
  straight to consent, while a new/logged-out user lands on the web `/signup` page
  (`screen_hint=signup`) and returns authenticated. Because the callback comes back
  to its caller rather than through the app's URL handler, one `await` spans the
  whole attempt and the in-flight PKCE secrets never leave memory. **Login uses
  this identical flow**, differing only in the `screen_hint`.
- **List** your reading list by walking the Siren API from the one entry point
  it knows, following whatever the server hands back: the collection's status
  tabs (labels and hrefs are the server's, rendered verbatim; the selected tab
  follows the response's `current` entry), each article (title, site, excerpt,
  thumbnail, read state), with pull-to-refresh, infinite scroll via the `next`
  link, and swipe-to-**mark-read** via each item's server-declared status action
  (the acted row leaves the tab it was invoked from; the article is kept, not
  deleted). The client follows the server's hrefs,
  link `rel`s and action/field names — never hard-coded URLs — so a server view
  change needs no app release. A link or action advertised without an href is
  treated as read-only.
- **Read in-app**: tapping a row opens the server's authenticated reader
  (Readplace reader content + AI summary) in a `WKWebView`, not the original
  source site. The sheet opens immediately on a skeleton while the app mints a
  browser session cookie from its bearer token and injects it into the web view;
  the reader and its in-reader XHRs are then authenticated. Pressing the reader's
  own **Mark as read** closes the sheet and re-reads the list to adopt the server's
  truth — it does not infer the new state and drop the row locally, so a toggle back
  to unread reconciles correctly (a deep-scrolled list keeps its scroll position and
  reconciles on the next pull-to-refresh); the **Original** link stays reachable from
  inside the reader. The mark-read signal is owned by the server: its chromeless
  reader posts a `markedRead` message to the app's `readplaceReader` WebKit handler,
  and the app injects no script and reads none of the reader's htmx internals — so
  the reader's request shape and endpoint can change without an app release. That
  handler carries four messages: `markedRead` (terminal, latched once per sheet —
  it closes the sheet and re-reads the list), `captureBlocked` (starts the hidden
  render that heals a blocked article), `captureAvailable` (starts that same render
  without a tap, as described below), and `statusChanged` (neither terminal nor
  latched — the reader's **Next Read** confirmation marks the article read, keeps
  the sheet open, and swaps the suggestion in while the list reconciles behind it).
  The page posts `captureAvailable` when it offers to capture a failed article. The
  app acts on it once per article per device, and never while a capture is already
  running: it dispatches a `readplace-capture-started` DOM event on the reader's
  `document`, which the server's markup turns into the capture poll, and uploads
  the render with `captureTrigger=automatic`, so the server judges it like a crawl
  instead of trusting it as the reader's own capture. The app names the event and
  nothing more, so what the page does with it can change without an app release.
  Whenever a capture, tapped or automatic, ends without a copy uploaded, the app
  dispatches a `readplace-capture-failed` DOM event on the same `document`, so the
  page ends its "Copying the page from your device" notice at once instead of
  polling until it gives up. After a tapped capture the page says the copy didn't
  arrive; after an automatic one it returns to the notice it showed before.
  A failed automatic capture is logged rather than shown (an expired session still
  signs the app out), and the capture button stays as the retry.
- **Save by sharing**: a **Share Extension** appears in the iOS share sheet for
  URLs/web pages, plain text, PDF documents, and one EPUB, MP3, M4A or MP4
  file — via a SUBQUERY
  `NSExtensionActivationRule` predicate ([`ShareExtension/Info.plist`](./ShareExtension/Info.plist)
  explains why the dictionary keys cannot express PDF support without accepting
  every file type). For a page, it loads the URL in an off-screen `WKWebView`,
  captures `document.documentElement.outerHTML`, and uploads it as a
  `multipart/form-data` `{url, mediaType, title, content}` body to
  `POST /queue/save-content`. A PDF the payload carries as a file is uploaded
  as-is (no render, no refetch); a shared URL that merely resolves to a PDF is
  fetched directly (the web view declines to render it) and uploaded as
  `application/pdf`. Both PDF routes respect the same 25 MiB client ceiling and
  require the `%PDF-` magic header. If capture fails, or a shared PDF is blocked
  or oversized, it degrades to the URL-only `save-article` path — and the
  server's crawler, which allows far larger PDFs, then fetches it. (A payload
  that instead exceeds the *server's* cap comes back with that same URL-only
  fallback action.) A PDF shared with no web link at all (e.g. straight from
  Files) reports "Readplace can't save a PDF without its web link." and "Open
  the PDF in your browser and share it from there." — articles are keyed by URL.
  A share may hold one book, audio or video file, with nothing beside it but web
  links and text: any other file would be lost without a word, so the rule does
  not offer Readplace for it. The file goes straight to storage on a background
  `URLSession`, because it can be hundreds of megabytes: iOS keeps sending after
  the card closes, and the app confirms the save when iOS wakes it or the reader
  next opens it. An upload that is unfinished or failed shows above the bottom of
  the reading list.
- **Add links via Share**: the `+` button is a client-side control — an
  `add-links-help` affordance the app injects itself and treats as canonical,
  ignoring (deduping) any the server also advertises. It opens a sheet whose
  `WKWebView` renders the server's help page at a client-held path
  (`AppConfig.addLinksHelpPath`), so the instructions ship via a hutch deploy
  rather than an App Store release. The sheet is chromeless like the reader and
  account: it carries the `?shell=app` marker, so the page renders its own
  **← Back to readlist** deep link, which the webview intercepts to dismiss — all
  three in-app sheets return to the list identically, instead of this one wearing
  a native nav bar. If the page can't load, a native fallback still teaches Share
  and carries its own back button. There is no in-app paste box; capturing a page
  is the Share Extension's job, and the server's `save-article` URL-only action is
  reached only through that Share flow, never the toolbar.

It speaks `application/vnd.siren+json`, sends `Authorization: Bearer <token>` on
every request, and refreshes the token once on a `401` — the same contract the
extension uses. See [`../../../.claude/skills/hypermedia-api-design/SKILL.md`](../../../.claude/skills/hypermedia-api-design/SKILL.md).

---

## Layout

```
projects/native-apps/ios/
├── project.yml                  # XcodeGen spec (source of truth for the project)
├── Makefile                     # make ipa / ipa-staging / generate / open / test / test-staging / run-local / clean / clean-sim
├── scripts/build-unsigned-ipa.sh  # one command → installable unsigned .ipa
├── App/                         # the SwiftUI app target (lists + sign-in)
├── ShareExtension/              # the share-sheet target (renders + saves)
├── Shared/                      # code compiled into BOTH targets
│   ├── AppConfig.swift          #   compile-time server URL, client id, App Group id
│   ├── PKCE.swift               #   S256 verifier/challenge
│   ├── OAuthService.swift       #   authorize URL + token exchange/refresh/revoke
│   ├── TokenStore.swift         #   tokens in the shared App Group
│   ├── SirenModels.swift        #   Siren ⇄ Article decoding
│   ├── ReadplaceAPI.swift       #   the Siren client (list/save/update-status/session)
│   ├── URLDetection.swift       #   first http(s) URL in shared text
│   ├── HTMLCaptor.swift         #   WKWebView → document.documentElement.outerHTML
│   └── SaveSharedPage.swift     #   share-save orchestration (testable, no UIKit)
└── Tests/                       # XCTest unit + journey tests (URLProtocol-stubbed network)
```

The `.xcodeproj` is generated from `project.yml` by
[XcodeGen](https://github.com/yonaskolb/XcodeGen). It's committed for
convenience; regenerate anytime with `make generate` (`brew install xcodegen`).

---

## One command → installable unsigned build

From a Mac with Xcode's command-line tools and `brew install xcodegen`:

```sh
cd projects/native-apps/ios
make ipa
```

This generates the project, builds the app **with code signing disabled**, and
packages it (with the embedded share extension) into
`build/Readplace-unsigned.ipa`.

A stock iPhone can't run a *truly* unsigned binary, so you install the IPA with a
sideloader that re-signs it with your **free Apple ID** at install time — no paid
account, no Xcode project fiddling:

- **Sideloadly** (https://sideloadly.io): drag the `.ipa`, enter your Apple ID, **Start**.
- **AltStore** (https://altstore.io): **My Apps → + →** pick the `.ipa`.

Both also wire up the **App Group**, so the share extension can read the token the
app stores. The free-account signature lasts 7 days; re-run `make ipa` and
re-install to renew.

For a build that targets the deployed **staging** stack instead of production,
run `make ipa-staging` (or `nx run ios:compile-dev`). It sets the
`STAGING` Swift compilation condition and writes a separate
`build/Readplace-staging-unsigned.ipa`, so a tester signs in against staging
without typing a URL. Same bundle id, so it replaces the prod app on a device.

Run the tests with `make test` (boots a simulator); it also recompiles the
`STAGING` condition as a smoke pass — run that alone with `make test-staging`.

To run the app in a simulator against a local server, start `pnpm dev` in
`projects/hutch` (it listens on `http://127.0.0.1:3000`, which the Simulator
reaches as the Mac's own loopback) and run `make run-local`: it compiles the
`LOCAL_SERVER` condition, then installs and launches the app on this checkout's own
simulator, created on first use from the newest iPhone runtime. `make clean-sim`
deletes that simulator (and any this checkout made on an older runtime), so the
next `make test` or `make run-local` creates a fresh one.

---

## Alternative: build & run from Xcode (dev signing)

You need a Mac with **Xcode 15+** and an Apple ID (a free personal team is fine).

1. **Open the project**
   ```sh
   cd projects/native-apps/ios
   make open          # or: open Readplace.xcodeproj
   ```

2. **Set a unique bundle id + your team** (both targets). Bundle ids are globally
   unique on Apple's side, so the project's `com.readplace` bundle id will
   likely need changing:
   - Select the **Readplace** target → **Signing & Capabilities** → set
     **Team** to your Apple ID and change the **Bundle Identifier** to something
     unique, e.g. `com.<you>.readplace`.
   - Select the **ShareExtension** target and do the same, keeping it a child of
     the app id, e.g. `com.<you>.readplace.ShareExtension`.

3. **Confirm the App Group** (both targets share one). Under **Signing &
   Capabilities** both targets list an **App Groups** entry
   `group.com.readplace`. Keep them identical on both targets. If
   Xcode flags it, click to register it (App Groups work with a free personal
   team). If you change the id, also update `AppConfig.appGroupId` in
   `Shared/AppConfig.swift` to match.

4. **Plug in your iPhone**, select it as the run destination, and press **Run**.
   The first time, approve the developer certificate on the phone under
   *Settings → General → VPN & Device Management*.

5. **Login** in the app (the build targets `https://readplace.com`).

6. **Save by sharing**: in Safari (or anywhere with a link), tap **Share →
   Readplace**. The extension renders the page and saves it; pull-to-refresh in
   the app to see it appear.

> Free personal teams give a 7-day provisioning profile, so the app stops
> launching after a week until you re-run it from Xcode. That's expected with a
> free personal team.

---

## Recording the share demo

`scripts/record-share-demo.sh <article-url> "<title fragment>"` records the demo the web
serves from `/help/add-links`, driving Safari's share sheet with a UI test and capturing the
Simulator with `simctl io recordVideo`. It signs the app in first, then films the save and the
article arriving at the top of the reading list. The hutch media toolkit encodes the take — see
[its runbook](../../hutch/scripts/media/README.md).

```sh
SIM_UDID=<udid> READPLACE_EMAIL=… READPLACE_PASSWORD=… \
  ./scripts/record-share-demo.sh <article-url> "<title fragment>"
```

The `ReadplaceUITests` target it uses is deliberately outside the `Readplace` scheme, so
`make test` and CI never build it. Pick an article the account has not saved: a second save
reports "Already saved" instead of the first-time copy.

## Tests

`make test` (or `Cmd+U` in Xcode) runs the XCTest suite. The network is stubbed
with a `URLProtocol`, so tests exercise the real client logic — headers, bodies,
redirects, retries — without a server. `make test` then enforces a per-file
line-coverage gate (`scripts/check-coverage.py` against
`scripts/coverage-baseline.json`): pure SwiftUI views and WebKit/OS-boundary glue
are excluded, and every other source file must stay at or above its recorded
floor — a ratchet the logic files are walked toward 100%. Coverage focuses on
boundaries and edge cases:

- **Siren decoding**: rich vs. minimal entities, JSON `null` image/`readAt`,
  read-state from `status`/`readAt`, title fallback to URL, entities without
  properties dropped, a link/action advertised without an href tolerated and left
  unactionable, empty collections, `next`/`prev` pagination, collection warnings,
  ISO-8601 dates with/without fractional seconds, error bodies with and without a
  fallback action.
- **Href resolution**: scheme-less hrefs resolved against the origin, `http(s)`
  and the app's own deep-link scheme passed through, any other scheme treated as
  absent.
- **PKCE**: the RFC 7636 verifier→challenge vector, verifier length/alphabet,
  URL-safe challenge, uniqueness.
- **OAuth**: authorize-URL parameters, code exchange body + token storage,
  refresh keeping vs. replacing the refresh token, failure paths, revoke clears
  tokens.
- **API**: entry-point `303` redirect with the `Authorization` header preserved,
  `401` → single refresh → retry (and no retry loop when refresh fails),
  `save-content` multipart body + fallback to URL-only on an error action,
  the external content fetch never leaking the bearer token, `save-article`,
  the status action posting the urlencoded `status` field, following the `303`
  back to the collection and verifying the status at the protocol level only (any
  non-2xx/3xx surfaces a generic server error — no per-code special-casing),
  `bootstrapSession` reading back only the cookies this mint changed in the store
  URLSession parsed — the freshly-set `hutch_sid`, not a stale cookie an earlier
  request left in the jar (refreshing the bearer once if expired) — while keeping
  the minted `hutch_sid` out of the process-wide shared cookie jar, and
  missing-token handling.
- **TokenStore / URL detection**: persistence and partial-token edge cases;
  http(s)-only link extraction that ignores `mailto:`/`tel:`.
- **Login & share-save journeys**: the two orchestration seams end-to-end through
  the real session/API types. Sign-in — `completeSignIn` exchanging the code and
  flipping the session to logged-in (and rejecting a state-mismatched callback
  without exchanging the code), then a reading-list load preserving the bearer
  token across the entry-point `303`, and both sign-out paths (`logout` /
  `forceLogout`) dropping the minted `hutch_sid` session cookie.
  Share-save — `SaveSharedPage` saving rendered HTML via `save-content`, saving a
  shared PDF's fetched bytes as `application/pdf`, uploading share-sheet-delivered
  PDF bytes without rendering or refetching (and rejecting delivered bytes missing
  the `%PDF-` magic header), degrading to URL-only when the
  capture is empty, the PDF fetch is blocked, or the server refuses the payload
  with a fallback action, short-circuiting before any network call when logged out
  or when there's no link (even when PDF bytes were delivered), and reporting
  no-op when the server advertises no save
  action; plus the `HTMLCaptor` navigation-response decision (render HTML vs.
  capture a main-frame PDF as a file) in isolation.
- **Web-auth flow (shared by Login & Sign up)**: the native authorize requests
  (`readplace://oauth-callback` redirect + `screen_hint=login`/`signup`), the
  in-app auth session presenting that URL verbatim over https and its captured
  callback being exchanged with the same request's own PKCE verifier, a dismissed
  sheet reporting nothing rather than an error, a failed presentation and a
  dismissal both exchanging no code, and the mapping from
  `ASWebAuthenticationSession`'s `(URL?, Error?)` completion onto those outcomes
  (`canceledLogin` → dismissed; anything else → failure).
- **Chrome-first content links**: the unconditional rewrite of one of our own URLs
  to `googlechromes://`, opening Chrome with the default-browser fallback taken
  only when the system reports Chrome can't be opened, and third-party links and
  non-web schemes handed to the system untouched.

`make test` then runs a **staging smoke pass** (`make test-staging`): it
recompiles the app, extension and tests with the `STAGING` condition and runs
`AppConfigTests` under it. The full suite can't run under `STAGING` — the OAuth
and login/sign-up tests pin the production authorize host — but compiling everything proves the
staging build stays green, and the smoke test asserts the `#if STAGING` server
selection resolves to the staging stack. CI runs `make test`, so this path is
exercised on every run, not only when someone builds `make ipa-staging` by hand.

## Notes & caveats

- **App icon.** The app ships a brand icon — a navy serif ampersand with the
  warm-amber marker dot (see [BRAND_GUIDELINES.md](../../../BRAND_GUIDELINES.md)) — in
  an `Assets.xcassets` catalog, regenerated from the brand geometry by
  `scripts/make-appicon.sh`. Compiling the catalog (`actool`) needs the iOS
  **platform/simulator runtime** installed (`xcodebuild -downloadPlatform iOS`),
  the same prerequisite as device archiving; on a partial Xcode with only the
  device SDK the build fails at `actool` until the platform is installed.
- **Login brand mark.** The logged-out `LoginView` shows the same mark — the
  serif ampersand and amber dot — above the title, as the `BrandMark` image set in
  the asset catalog. It has light (navy ampersand) and dark (white ampersand)
  variants so it stays legible on both login backgrounds, rendered from the brand
  geometry by `scripts/make-brandmark.sh`. The same script copies each PNG into
  the Android app's `drawable-*` and `drawable-night-*` folders as
  `brand_mark.png`, so both login screens ship the same bytes.
- **Builds from the repo's devbox shell.** Every Xcode entry point — `make test`,
  `make test-staging`, `make run-local`, and `build-unsigned-ipa.sh` (so
  `nx run ios:compile` too) — runs through [`scripts/xc.sh`](./scripts/xc.sh), which scrubs the nix
  toolchain out of the environment and points at the real Xcode. This is
  load-bearing, not tidiness: `xcodebuild` treats environment variables as
  build-setting overrides, and the devbox/nix shell exports `CC`/`CXX`/`LD`/`AR`/…
  plus a `DEVELOPER_DIR`/`SDKROOT` aimed at a nix macOS-only SDK. `LD=ld` swaps
  Xcode's link *driver* (clang) for the bare linker, which then cannot parse the
  driver flags Xcode still passes, and every link dies with
  `ld: -objc_abi_version '-Xlinker' not supported`; the nix `DEVELOPER_DIR` also
  makes xcodebuild resolve the wrong simulator set (hence the UDID-matched `SIM`
  default, a per-checkout device on the *newest* installed runtime). **Route any new
  `xcodebuild`/`xcrun` invocation through `xc.sh`** — it runs system tools out of
  `/usr/bin`, and it picks the newest installed Xcode, the same rule
  `scripts/fastlane.sh` uses, so the tested and shipped toolchains can't diverge.
  (`xcodegen` needs no scrub: it neither compiles nor links.) CI's runner has no
  devbox, so it never hits any of this — **a green CI says nothing about a local
  build**, and that drift is exactly how `make test` became unbuildable in this
  repo's own shell while `make ipa` kept working. `scripts/fastlane.sh` keeps its
  own scrub deliberately (it must also put Homebrew Ruby ahead of `/usr/bin` for
  `fastlane match`). `build-unsigned-ipa.sh` additionally builds the app target
  with `-target` (not `-scheme`) so it links against the `iphoneos` SDK without
  needing the iOS *platform* registered for a destination.

- **Tapping an item** opens the server's authenticated reader in an in-app
  `WKWebView`. The sheet opens immediately on a skeleton; the app mints a browser
  session cookie from its bearer token and injects it into the web view before the
  first navigation, so the reader and its in-reader XHRs are authenticated.
  **This needs the server change deployed first** — see "Server dependency" below.
- **Server dependency / deploy ordering.** The reader and reading list rely on
  additive server surfaces that must be **deployed before** this build ships to
  TestFlight: the entity-level `update-status` action; the `create-session`
  collection action the app discovers to mint its reader session (with a fixed
  `POST /auth/session` fallback for an older server); its sibling
  `create-browser-handoff` action, which mints the single-use code that signs the
  external browser in when the app opens a readplace.com link (with a fixed
  `POST /auth/handoff` fallback); the `isRead` property the row
  reads (falling back to the `status`/`readAt` derivation when it is absent); and
  the server-authored reader bridge (`READER_MARK_READ_BRIDGE_SCRIPT`, which posts
  `markedRead` to the app's `readplaceReader` handler). All are additive and
  non-breaking for an older app, which simply doesn't see them. The one directional
  constraint runs the other way: because this build injects no mark-read script of
  its own, it depends on the server emitting the bridge — so a hutch rollback below
  that change while this build is in the field leaves the reader's **Mark as read**
  without its auto-close/reconcile (the mark still records server-side; the list
  reconciles on the next pull-to-refresh). Keep the server at or above the bridge
  change for as long as this build is live.
- **Both Login and Sign up authenticate as the app's own `ios-app` client.** The
  flow returns via the native `readplace://oauth-callback` redirect, registered on
  the `ios-app` client and handed to `ASWebAuthenticationSession` as its
  `callbackURLScheme`; `/oauth/authorize` accepts an optional `screen_hint`
  (`login`/`signup`). Adding the `ios-app` client is additive, but switching the
  app onto it is a one-time breaking change for existing installs: earlier builds
  authenticated as `hutch-chrome-extension`, and `readplace://oauth-callback` has
  been removed from that client so the redirect URI belongs to `ios-app` alone. A
  refresh token minted under the old client is rejected once the app sends
  `client_id=ios-app`, so each existing install must sign in again once (the live
  access token keeps working until it expires, so the forced re-login is deferred,
  not immediate). Deploy the server with the `ios-app` client before the build
  that uses it — an older build still sending `hutch-chrome-extension` +
  `readplace://oauth-callback` can no longer start a login. This one-time
  re-login was a bounded cost while the app shipped only via TestFlight /
  sideload, where the tester pool turns over quickly. Once it is on the App
  Store, users stay on old builds for a long time, so a change like this — one
  that invalidates existing installs' credentials — is no longer safe to make
  unilaterally: future server-side auth changes must stay backward-compatible
  with shipped App Store builds. The native scheme is identical across
  production and staging, so sign-in needs no per-environment callback
  registration.
- **The server URL is fixed at build time** in `AppConfig.serverBaseURL` — there
  is no Server field on the sign-in screen. `make ipa` targets production;
  `make ipa-staging` compiles with the `STAGING` condition to target staging;
  `make run-local` compiles with `LOCAL_SERVER` to target a dev server on
  `http://127.0.0.1:3000`.
  Sign-in returns through the native `readplace://oauth-callback` redirect
  (`AppConfig.nativeCallbackURL`), registered for `ios-app` in
  `built-in-clients.ts` and identical across production and staging.
