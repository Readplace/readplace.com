# Development Guidelines

This file documents **why** — rationale, constraints, and policy. The code documents **how**: when a section here starts narrating mechanics the code already shows, condense it to the why and describe how to find the code.

## Setup

1. Install devbox: https://www.jetify.com/docs/devbox/installing-devbox#linux
  a) if unable to install devbox, check [devbox.json](./devbox.json) for required tools and install them manually (Node.js, AWS CLI, Pulumi, etc.), Check [.envrc](./.envrc) for required environment variables and set them in your shell profile (e.g., .bashrc, .zshrc)
1. Run pnpm install to install dependencies

## Evidence Over Speculation

Every change must fix a problem that has been observed — a failing run, a measured behaviour, a reproduced bug — or implement an explicit requirement. Do not add guards, fallbacks, canaries, or standing infrastructure for problems that have not happened, even when a plan or a review proposes them: ask for the evidence or leave them out. If a safeguard still seems worth having, propose it as its own change with the evidence that motivates it.

## Product Constraints

### P0 — an accepted link is immediately visible in the reader's queue

Saving a link is Readplace's primary promise. After the applicable admission checks pass, persist the reader's submitted link and make it visible in their queue before acknowledging the save. The reader can open the original link immediately and after all background retries have failed. Redirect resolution, an HTTP error or timeout, parsing, and summary generation can change the details shown on that entry. They cannot decide whether the reader gets to keep it.

This is an owner requirement from 2026-12-17. Upload → Link reported a Beehiiv link as saved after only dispatching a command. The resolver exhausted its retries and the reader had no card. A regression test for each save entry point must hold the enrichment worker stopped, save a valid URL and read the entry through the normal queue, then exhaust retries and read the same entry again. A later successful resolution must preserve the reader's state and respect intervening removals. [Incident and release gate](./projects/hutch/docs/queue-save-durability-review.md)

### Imports are self-serve and public

Importing is a top-of-funnel acquisition path: it is reachable **logged out**, not gated behind auth. Do **not** restore the removed "Import Your Data" landing-page card.

Why the flow is shaped the way it is (the import page module — the router that mounts the `/:id/commit` route; grep for it — shows the mechanics): auth is deferred to **commit** so the whole upload-and-review works logged-out, and anonymous sessions are reached by **capability** (the unguessable import id), not by owner — that is what lets signup round-trip back to the same review with selections intact. Only the commit route carries the save gates: the middleware that rejects a locked, unverified-past-window account (in the main app's web middleware directory), and the free plan's daily new-save allowance. A commit saves what the allowance grants and keeps the rest selected in the session, so an import larger than a day's allowance finishes on a later day instead of losing the reader's review. Committed links stub-save first and enrich asynchronously so cards appear immediately. Files or imports above the caps in the shared domain package's import-session rules (the module that fixes the per-import URL and upload-byte limits — grep the domain package for `2_000`) are refused, and every surface that names the caps tells the reader to split the export and import the parts one at a time. There is no concierge import path — do not reintroduce one.

### Crawler Health Canary Is Load-Bearing

A failure in the crawler source health canary (the `tier-1-plus-pipeline-health` nx target of the crawler package — `pnpm nx show projects --with-target tier-1-plus-pipeline-health` names it; the source list is the module that target's script imports it from, in the package's scripts directory) means production traffic is also blocked for that source. Every entry exists because a real user tried to save that type of URL and the crawler broke on it. When a canary fails, fix the crawler until the canary's URL loads — do not delete the entry to make the workflow green. Removing a source silently accepts that readers will get "Sorry, we couldn't save this link" for any URL matching that edge-sniffer's fingerprint (Cloudflare TLS fingerprinting, Fastly JA3, etc.).

Workflow for a canary failure:
1. Reproduce the failing fetch locally against the same URL before touching any code.
2. Find the block (status code, Cloudflare `cf-mitigated` header, body contents) and pick a mitigation that hits the real origin (HTTP/2 fallback, header tweaks, oembed, etc.).
3. Re-run the canary locally until the failing source passes — never commit until it does.
4. Only then push and watch CI.

One exception: when the origin refuses our egress outright — every transport leg blocked, no mitigation that reaches it — comment the entry out together with the evidence, and treat reaching that origin as its own work. A commented entry still records that a real save path is broken; a deleted one records nothing.

### A reader's own capture is never failed by the judge

A tier-0 candidate (a browser-extension capture, an iOS share, a `save-content` upload, a PDF upload, a Gmail newsletter body) is the page the reader saw and chose to keep. The model that ranks candidates during content selection may not turn a readable one into a failed save. Its `none` verdict is terminal: the crawl is marked failed and nothing retries it, unless the save is a YouTube video (see **YouTube video card** below), a Facebook or Instagram post (see **Social post card** below) or the page was fetched and never rendered (see **One render after a refusal** below). When every candidate set started going through the judge on 2026-10-07, it rejected the staging reader-path upload in about 30% of runs. The same path was open for real captures saved alongside a live 403 or 404 page.

Content selection enforces this with two rules (grep the save-link select-content module for the comparison log line's `selectionRule` values):

| Rule | When it applies | What happens |
|---|---|---|
| `first-capture` | A lone tapped capture of a non-wrapper host is the article's first content | It is served without asking the judge |
| `own-capture-over-verdict` | The judge answers `none`, there is no committed content and no earlier canonical, and this save's attempt holds a readable tapped capture that is not of a wrapper host | The capture is selected anyway |

**Lone first body:** after both rules, a selection with one candidate on an article with no committed content (the same first-content test the rules above use) skips the judge. A body that answered HTTP 400 or more ends `no-readable` (`lone-error-status`); in the day to 2026-11-03 the judge rejected all 87 such runs. A body of 100 words or more that is not of a wrapper host is selected (`lone-body`). The judge had rejected 81 such pages that day, such as paywall teasers, cookie walls and navigation pages, and the owner accepted that on 2026-11-04 to cut about a third of content-selection spend. A shorter body is judged, and so is a wrapper-host body that did not answer an error status. An automatic capture takes this rule like a crawl copy; it never takes either rule above.

Several candidates that hold the same body count as one for `lone-body`. A save of a newsletter tracker link fetches its destination twice, once directly and once through the tracker, and the judge then rejected a public preview that a direct save of the same page stores: 5 failed saves on the 2026-11-12 report held 174 to 275 words this way, and the owner approved the extension that day. It does not apply when any of those candidates answered HTTP 400 or more, when their bodies differ, or when one of them is a tapped capture; each of those is judged. `lone-error-status` still needs a single candidate.

**One render after a refusal:** when the judge finds nothing readable in a page that is the save's only candidate, answered 2xx and was not rendered, selection asks for one free render before the save fails (grep the save-link select-content module for `judged-unreadable`). The rendered page is judged beside the refused one, on the article the reader would be served, and is never accepted for its length alone: on 1 January 2027 a render of 12 such pages gave, on 4 of them, only the site's cookie notice, 1,525 words or longer.

**Near-identical refresh:** a refresh takes the freshly fetched body without asking the judge (`near-identical-refresh`) when it and the committed canonical are the only two candidates, both are live crawl copies of a non-wrapper host, and the bodies are near-identical: at least 0.99 of their sentences are shared, the fresh body is at most 50 words shorter, and it renders at least as many images and as many tables as the canonical once both pass the reader's sanitiser. In the week to 2026-11-15 the judge was paid for 51 such pairs, 4,194,432 of that week's 11,933,550 input tokens, and kept the old body on 22 of them; each of those 22 fresh bodies was the live page's own edit (12), a markup change (9) or junk removed (1). The owner approved the rule on 2026-11-19, accepting that it takes a copy the judge refuses: the judge kept the original over a copy with a 47-word consent banner added, 2 of 2 times, though none of the 51 fresh bodies held one. The image count is what stops a body whose formula images became markup the reader drops (Wikipedia's DEFLATE page, 0.9955 similar, one image lost), so media is counted after sanitising. A save, a recrawl, a pair beside a capture or an archive copy, and a canonical that is a capture are all judged. Change the threshold or a guard only with a new measurement, and do not extend the rule to a capture.

**Tapped, not automatic:** both rules trust a capture because the reader chose it. A capture a client took without the reader's tap carries `captureTrigger: automatic` on its tier-0 manifest. Nobody chose it, so it competes like a crawl copy: neither rule applies, a `none` verdict fails it, and it never raises `ownCaptureFailed`. A manifest whose `captureTrigger` is `manual` or absent holds a tapped capture.

**Browsers copy on a tap only:** the Chrome and Firefox extensions send a copy of a page only when the reader asks: a save, or "Capture it here" on a failed article (decided 2026-12-26, after the owner handed the decision over). A copy is the reader's to give, and the one taken when they opened a failed article was not asked for. It was of some use: from 14 October to that date at least 21 such copies were stored, counting the phone apps, and 7 are an article's text today, none of them stored after 16 November; in the last 30 days 3 were stored and none was used. A tap gets the same copy. The phone apps still take one. Do not restore it in an extension without the owner's decision; the reader-rescue test named for a tap guards it. Because an extension no longer copies by itself, a web page opened in a browser that has one starts the server's attempt on a blocked article like any other opening, and the button comes back if that attempt fails. Only a phone app, and the readlist requests an extension makes in the background, are still waited for (grep the main app for `requestCanCapture`); the route tests named for a browser that has the extension guard it.

**Boundary:** once an article holds committed content, a capture is still judged, so a co-saver's unreadable capture cannot replace a readable canonical. A committed body with no words and no media is not committed content, so both rules apply as on a first save: 166 rows held one on 2026-10-13, left by the lone-source shortcut that selection dropped on 2026-10-07. A body whose copy was removed is not committed content either: on 2026-12-27 a capture tapped after a removal was judged and lost in a reproduction, and 3 production rows named a blocked copy. A tapped capture may end `no-readable` only when the deterministic readability check rejects it (a blank body, or no words and no media) or when it falls outside the boundary above.

**Guards:**
- An invariant test in the select-content module runs every tier-0 producer against every judge outcome. The test file is named for this rule.
- A sibling test runs an automatic capture against the judge's outcomes (none, a winner, a provider rejection, an HTTP 500) and fails if either rule applies to it. Its file is named for that boundary.
- The comparison log line carries `ownCaptureFailed`, which reports any remaining breach, and each candidate's `captureTrigger` when it has one. The `select-content-own-capture-failed-alarm` CloudWatch alarm emails the alert address on the first one.
- The daily Tier 1+ canary uploads a page through `save-content` and fails unless that upload is the content selected.

Do not remove either rule to "let the judge decide", and do not extend either rule to an automatic capture.

**YouTube video card:** when selection ends with nothing readable and the save's original URL parses as a YouTube video, selection fetches the video's oEmbed and commits a card (title, poster, channel) under `selectionRule: "video-card-fallback"` instead of marking the crawl failed. In the 45 days to 2026-11-02, 77 of 163 prod selections for a YouTube URL ended `no-readable` on a `none` verdict, mostly on an empty shell or the "Sign in to confirm you're not a bot" wall. The card applies only where the save would otherwise fail for having nothing readable: not while the live crawl is deferred to the render tier, not while an older stored capture is withheld from selection, and never over a readable candidate or a retained canonical. When oEmbed answers 404 the video does not exist, so the crawl fails as `not-found` (owner decision, 2026-12-23): the reader is told the page no longer exists, and opening it does not retry. That day, asked from a home connection, oEmbed answered 404 for 3 of the 279 videos readers had saved, and all three watch pages reported the video unavailable; a private video answered 403, two with embedding off 401 and a damaged id 400. The 404 is about the video, not about our access to it, so it also replaces a `blocked` or failed-fetch reason. It does not replace `capture-unreadable` for a capture made in the same save attempt, because the reader is then offered another capture; a later crawl of that row can still end `not-found`. Only 404 means gone: on any other refusal or a timeout the save fails as before. Do not remove this rule to "let the judge decide" either. A watch page whose `ytInitialData` parses is built by the YouTube site rule (grep the article-parser package for `ytInitialData`), so the card covers only pages without it.

**Social post card:** when selection ends with nothing readable and the page this attempt fetched is a Facebook or Instagram post whose metadata holds a caption and a picture, selection commits a card from them (`selectionRule: "social-card-fallback"`) with no further request (owner decision, 2027-01-02). 13 failed saves on #1753 held a login form of about 4 words beside that metadata. The card also replaces a page under 100 words that the judge chose or kept and that lacks the caption: the judge is shown the page's title, which holds the post, and on 2 January 2027 it accepted the login form on 1 of 14 such pages. A capture, an archive copy or a longer page is never replaced. Counts are never shown: 6 of the 13 changed between two fetches. Add an address or title shape (grep the crawl-article package for `on Instagram`) only after observing it.

### A failed crawl never hides an article readers can read

On 2026-11-30 an operator recrawl turned a readable 1,236-word article into "not found". The admin route moved the row from `ready` to `pending` before it dispatched, the fetch answered 404, and the failure write, which spared only a `ready` row, marked the crawl failed and the summary skipped. The stored body and its summary were intact throughout.

| Rule | Where to find it |
|---|---|
| An operator recrawl leaves a `ready` row `ready`. It records its own attempt on the row (an id, a pending or settled outcome, a failure reason), and only a row that is not `ready` goes back to `pending`. The full crawl request and the metering-ledger reset happen either way | The crawl-state store's start write: grep the article store for `operatorRecrawlRequestedAt = :requestedAt` |
| A transition that takes an article away from readers declares it, and the aggregate orchestrator drops it over a `ready` row: no crawl or summary write, no effect | Grep the domain package for `unless-published` |
| The same write is conditional in DynamoDB on the row still being not `ready` under the canonical its decision read. A write that loses to a commit is decided again from the row as it is now | Grep the article store for `publishedCrawlStatus` |
| Selection may withdraw a `ready` row only after it read the served body and found none readable: capture removal, a withheld wrapper body, a body with no words and no media | Grep the save-link select-content module for `verified-unpublished` |
| Beside a readable committed body, a fresh live candidate that answered HTTP 400 or more does not compete. An archive or a capture still does | `selectionRule: "live-error-retained"` when nothing else was fresh |
| A committed body that is served but whose candidate cannot be loaded is kept without a comparison. It is never treated as a first save | `selectionRule: "uncomparable-canonical-retained"` |

The admin page and the Tier 1+ canary read the attempt they started, by its id, so a recrawl whose fetch failed reports that failure while the article stays readable. A newer request replaces the stored attempt, and a poll for the older id answers `superseded`. The first terminal outcome of an attempt stands. A deferred handoff settles nothing; the worker it hands to does.

Purge, capture removal and the canonical-identity rules still withhold content. Each makes the body unserved first, so none of them is refused here. A row left `ready` with no body to serve never settles: its page waits again at every opening, because every later failure is dropped as if a body were published (reproduced 2026-12-27). So when a capture removal leaves a row that records its copy's tier with no copy to show, the removal worker puts the row back to waiting for its first body, showing nothing from the removed copy, before it asks for new content (the save-link test named for a removed copy guards it). An upload keeps its name and kind. The fetch time and validators stay, so a refresh can still run on such a row. A refresh that stores a body over a `pending` row therefore marks it `ready` in the same write; left `pending`, the row lost that body when the crawl still in flight failed (reproduced 2026-12-27; the refresh transition's test guards it). A row the identity rules withhold still stays `ready`: 97 rows that day, all created before 2026-10-07, issue #1731.

**Guards:**
- The domain package's invariant test, named for this rule, runs every withdrawing transition against a published article, races a failure against a commit, and settles attempts.
- Two save-link tests named for it drive the recrawl handler, its dead-letter handler and recrawl selection over the real orchestrator.
- An admin route test named for it drives the real `POST /admin/recrawl` and compares the reader's HTML and Markdown before, during and after a 404.

Do not restore an unconditional pending write on the admin route, add a crawl-failure transition that does not declare its withdrawal, or read an attempt's outcome from the row's crawl status.

### Only a reader's opening buys the last residential render

When neither Web Unlocker nor a free render in Chrome can open a blocked page, one last Chrome render goes through the residential proxy, which bills by the gigabyte (about $0.026 a page). The owner approved it on 2026-12-25 on one condition: it is paid for only when a reader opens a readlist page that lists the article, or opens the article in the reader view, never on the crawl that follows a save.

The free Chrome render comes after Web Unlocker on purpose. Of 36 pages that both had opened by 2026-12-25, Chrome read less on 8: 271 words against 1,347 on one, 183 against 4,219 on another.

| Rule | Where to find it |
|---|---|
| An opening writes the crawl attempt it starts onto the article row. The email digest, the weekly Kindle book, the Siren readlist and the offline download start one too and write nothing. Apps and extensions load the Siren readlist in the background before a save, and an offline download loads a page the reader may not have opened | Grep the article store for `readerOpenedAttemptId` |
| The render is claimed only while the row still names the attempt being rendered. A first save, a later save, a refresh and an operator recrawl each run an attempt the row does not name | Grep the article store for `render-residential-on-view` |

**Guards:**
- The main app's test of which surfaces count as an opening (grep its tests for `opensAPage`).
- The save-link test named for this rule drives the crawl and the render handler over the in-memory stores, and fails if any start but an opening buys the render.

Do not let another start reach this render without the owner's decision.

### Gmail sender discovery is a deliberate Lambda self-loop

The Gmail discovery worker pages through a mailbox by re-entering its own queue: each page publishes a progress event that routes back to the same queue, and the progress branch dispatches the next page command to that queue directly (the discovery Lambda's composition root — grep the main app's runtime for `GMAIL_DISCOVERY_QUEUE_URL`). Lambda's recursive-loop detection follows that chain and cut it after roughly 16 invocations in production on 2026-09-12, which meant a mailbox of more than about eight pages could never finish loading. The Lambda is therefore provisioned with recursive-loop detection set to **Allow** (the shared Lambda component's opt-in input that creates the `FunctionRecursionConfig` resource — grep the infra-components package for it). Do not remove it, and do not "fix" a stalled discovery by restructuring the continuation into a longer chain of hops: termination is guaranteed by the page token running out, the generation fence on every page claim, and the DLQ consumer that marks an exhausted run failed.

### Gmail senders load once per mailbox, not once per page view

The Gmail newsletters page and every regular readlist's Preferences tab show the connected mailbox's senders from the discovery table (`hutch-gmail-discovery`: one state row and one row per sender, per Readplace user, checked against the connected account and gateway address) merged with the senders the six-hourly newsletter monitor has observed. Until 2026-11-06 the Gmail page also started a new discovery generation on every load that lacked `discovery=started`. Each start was a Gmail history list plus one metadata read per changed message, became a full 5,000-message rescan once Gmail had expired the cursor, and showed "Checking for new messages…" with a polling loop on every visit, while the Preferences tab showed "Checking…" for as long as that run lasted; one reader's counter had reached 6,728 checked messages on a 5,000-message window.

A discovery now starts in three cases only: the hidden load-triggered start the Gmail page renders while the connected mailbox has no discovery at all (grep the Gmail page component for `hx-trigger="load"`); the reader's own "Load senders" button on either surface; and the OAuth callback, when a scan was paused waiting for the reader to re-authorise. A new sender reaches both surfaces through the monitor's observations within six hours. Do not restore a load-triggered start, add a time-based refresh, or start a discovery from the Preferences tab to "keep the list fresh".

### The Newsletters filter reads the save row, never the inbox

On 2026-12-11 the owner reported that the readlist's Newsletters filter with Select all, and bulk actions on that selection, took a long time. The filter did not query saved articles. It walked the reader's inbox and joined four tables one point read at a time (emails, their links, each link's canonical identity, the save row), once for the listing and again for the count: about 30,000 sequential reads for 1,000 emails of 30 links, against a 30-second web timeout. Bulk preparation took one worker step per inbox email. These are counts from the code; nothing was timed in production.

Newsletters is now an origin, like Bulk and Unknown, read from the reader's own rows in `hutch-user-articles`:

| Rule | Where to find it |
|---|---|
| Every save attempt whose origin is a newsletter email adds its sender to the row's `emailSenders` string set, as a separate conditional write after the save. It runs whether or not the save wrote, because a save is skipped exactly when the row already exists | Grep the article store for `ADD emailSenders` |
| A row counts for a sender when its `emailSenders` or its email `provenance` names a selected sender. The listing, its total and bulk preparation all apply this one domain rule | Grep the domain package's non-test sources for `emailSenders` |
| The listing and its total come from one pass over the reader's partition, and a bulk action on the selection pages the same index with the same filter | Grep the workspace's non-test sources for `attribute_exists(emailSenders)` and follow the constant that holds it |

**Owner decisions, 2026-12-11.** An article counts for a sender when a save from that sender's email reached it; one the reader saved another way that a newsletter merely links does not. There is no backfill: a save made before `emailSenders` existed counts only through its own `provenance`, so a second sender's claim on it, and an article re-saved by hand after the newsletter saved it, are not listed.

**Guards:** the article-store contract test named for a newsletter save recording its sender runs every email-save producer of both stores against a row that already exists. The bulk preparation tests and the DynamoDB Local bulk script prepare a sender selection from save rows.

Do not read the inbox tables to answer a readlist filter or to prepare a bulk selection, do not add an email save path that skips the sender stamp, and do not backfill or restore the walk to recover the older saves without the owner's decision. A filter that one pass over the reader's rows cannot answer first writes what it needs onto the row at save time.

### Only a press checks the articles a reader already saved

A Smart Readlist files new saves only, so one made today opens empty beside everything the reader saved before it. On 2026-12-27 the owner asked for a way to run its purpose over those older saves. "Check unread articles", on the Preferences tab, does that: a worker asks the model about each unread save, newest first, and adds the ones that match.

| Rule | Why | Where to find it |
|---|---|---|
| Only the reader's press starts a check. Creating a Smart Readlist, editing its purpose or ticking the toggle does not | It spends money on the model and changes a list the reader arranged | Grep the main app's non-test sources for `smart/unread` |
| An added article keeps the date of its own save as the date it was asked for, never the time of the press | No date moves. Filing also refuses an article removed after that date, so the time of the press would bring back what the reader took out | Grep the save-link non-test sources for `sharedSavedAt: savedAt` |
| Links a newsletter email saved are left out, and the result says how many | `filter-email-links` is their only judge, and reading links is the reader's choice for each newsletter | Grep the save-link sources for `kind: "newsletter-link"` |
| One daily limit covers all of a reader's Smart Readlists. The page prints it from the same constant that enforces it | A second press, or a second readlist, must not buy a second allowance | Grep the domain package for `UNREAD_CHECK_RULE` |

Do not start a check from anything but the reader's press, do not date what it adds by the press, do not send newsletter links through it, and do not write the limit as a number anywhere else.

### The Gmail credentials table lives only while its KMS key does

The table that holds Gmail refresh tokens is encrypted under a customer-managed KMS key created beside it (grep the hutch infra for `hutch-gmail-credentials-key`), for CASA 4.1.3 and 6.7.1. AWS makes the table inaccessible when that key is disabled or scheduled for deletion, and archives it after seven days. Every connected mailbox then stops syncing, and a regular readlist's Preferences tab fails for every signed-in reader, because the web app reads this table there (a Smart Readlist's tab does not) whether or not the reader connected Gmail. Never disable the key, and never remove the key resource while the table's `SSEDescription` names it. To go back to the AWS-owned key, first deploy `serverSideEncryption: { enabled: false }` with the key kept, confirm `SSEDescription` is gone, and only then remove the key; do not `git revert` the commit that added the key, and never apply a preview that deletes the key and shows no change to the table.

### Gmail data has a published retention

The privacy page's "Connected Gmail accounts" section states how long each kind of Gmail-derived data is kept, because Google's review of the restricted Gmail scopes rejects a privacy policy that says nothing about retention or deletion, and requires practice to match what it says. Changing how long any of it is kept, or what a disconnect deletes, means changing the privacy page and its route test in the same commit.

| Data | Rule | Where to find it |
|---|---|---|
| Raw copies of imported mail under `gmail-import/` in the raw-email bucket | Hourly cleanup at 29 days from the original capture, with a 29-day S3 Lifecycle fallback. The published limit is 31 days. A missing capture clock falls back to the legacy job creation date, and orphaned objects are eligible immediately | The inbox stack’s `inbox-gmail-raw-cleanup` function, error and missing-success alarms, and raw bucket rule `raw-expiry` |
| Import and mark-as-read records (`hutch-gmail-history-imports`) | A disconnect deletes the reader's whole partition. Both kinds share it, so pending marks and any remaining historical marking rows go with the import records on purpose | The disconnect step that runs after the stored credentials are deleted, in the domain function that cancels imports with reason `disconnected` |
| Forwarding mappings | Kept after a disconnect on purpose, so reconnecting the same mailbox brings them back; deleted with the account | The route test about a mapping kept across disconnect and reconnect |
| Held mail (`hutch-inbox-gmail-held-mail` rows and their raw `inbound/` objects) | Kept after a disconnect on purpose; deleted with the account | The account-deletion handler's test |
| An imported or forwarded email removed with Newsletter Links Removal | Hidden at once; deleted 30 days later with everything stored for it, unless a restore brought it back | The purge handler that answers `PurgeRemovedNewsletterIssuesCommand` |

Do not add a sentence to the page that the code does not do, and do not lengthen the lifecycle rule without changing the page's number.

### iOS signs in *inside* the app, and opens our own content links Chrome-first

**Signing in never leaves the app.** App Store review rejected build 53 under Guideline 4 for handing the user to the default browser to authenticate, so Login and Sign up run `/oauth/authorize` in an `ASWebAuthenticationSession` (the App-target presenter that constructs one — grep the iOS Swift sources for `ASWebAuthenticationSession(`), which captures the `readplace://oauth-callback` redirect in-process. Do not route auth back through an external browser, and do not reintroduce the app-level deep-link handler the session replaced: the callback is returned to its caller, so the PKCE verifier lives in one `await` and never has to be persisted.

**Content links stay Chrome-first.** When the app opens a **readplace.com** URL that is *not* auth — the changelog banner's "Learn more" — it reuses the user's existing **Chrome** web session: most users browse in Chrome but never change the iOS default-browser setting, so their OS default stays **Safari**, where they are not signed in. The app rewrites such a URL to Chrome's `googlechrome(s)://` scheme (the Shared-target rewrite — grep the iOS Swift sources for `googlechrome` — opened by the App-target opener that calls it through the seam wrapping `UIApplication.shared.open`) and must **not** fall back to the OS default browser when Chrome is installed — the fallback fires only when the system reports Chrome can't be opened (not installed). Do not reintroduce a `canOpenURL` pre-check to decide the browser (a false-negative probe silently routes the user into Safari and regresses session reuse); let the actual open result decide.

The rewrite is **scoped to our own host** (the iOS app config's server host — the value the rewrite compares the URL's host against), and must stay that way. A link to someone else's site — the bulk of what an article body links to — is handed to the system untouched, because a custom scheme can never be claimed by a **Universal Link**: rewriting it would stop `apps.apple.com`, `youtube.com`, or `x.com` handing off to their native apps, and would override a default browser the user deliberately chose, all to reuse a Readplace session that does not exist on those hosts.

Reuse also depends on the `hutch_sid` session cookie being **persistent** — it carries a `maxAge` (bounded by the server session TTL; the cookie name and its max age are exported together by the shared package that mints and reads the server session cookie — grep the workspace packages' non-test sources for `hutch_sid`) so a Chrome login survives Chrome fully closing; do not downgrade it back to a bare session cookie.

### Webmail pages never leave the store

A webmail tab — Gmail, Outlook and the other hosts on the domain package's non-article host list (grep its non-test sources for `"mail.163.com"`) — is someone's mailbox, not an article, and its URL is generic: every Gmail user's first inbox is `mail.google.com/mail/u/0/`. Article rows, bodies and summaries are keyed by URL and shared by everyone who saves or opens that URL, so a webmail row can hold another person's mailbox. Each surface used to check the host for itself, and a branch added to a route above that route's own check served a stored webmail body.

The rule therefore lives in the read ports, and their types carry it:

| Read | What a webmail URL gets |
|---|---|
| Article body | `not-an-article`, never a body |
| Summary | `skipped` |
| Display metadata (title, site, excerpt, word count, image) | The host stub |
| Related-articles and past-reads rows | Dropped |

Only the functions that apply the rule can mint the body and summary brands (grep the domain package's non-test sources for `brand<"ArticleBody">` and `brand<"ShownSummary">`). Every function written to turn a body into reader output — HTML, EPUB, markdown, MCP — takes the branded body, so a body that skipped the rule does not compile into one.

- Read an article row's body, summary or display metadata only through those ports, and never mint either brand another way.
- A new renderer types its body input as the branded body. The generic HTML converters (markdown, EPUB XHTML) take plain strings because they also convert other HTML: hand them a body only from a branded value.
- A surface's own host check drives behaviour only — no crawl, no polling, the not-an-article notice. It is not what keeps a webmail row private.

### China mainland readers get no AI-written text

App Store Connect asks, for China mainland, whether the app distributes AI-generated content. That needs a Security Assessment with a Chinese regulator, which Readplace cannot file, so on 2026-11-20 the owner chose to withhold the model-written text instead and answer "No". The answer stays true only while nothing the model wrote reaches these readers.

| Signal | Where it comes from |
|---|---|
| Viewer country `CN` | CloudFront's `cloudfront-viewer-country`, trusted only behind the edge secret |
| App Store storefront `CHN` | The iOS app's `x-readplace-storefront` header on native requests and `readplace_storefront` cookie in the reader web view |

Either signal withholds. The summary is read as skipped, and Next read and Already read come back empty, because each suggestion carries a model-written reason. The rule lives in the read ports, as the webmail rule does: they take a required, branded access value that only the domain's generated-content module can mint (grep the domain package for `brand<"GeneratedContentAccess">`). Withholding happens when the text is read, never when it is stored, because a row is shared by readers in every country. The digest and starter emails have no request behind them, so they read `mainlandChinaSeenAt` from the reader's user row (grep the domain package for it). The web app writes it the first time a signed-in browser or Siren request carries either signal (MCP and token-markdown requests are left out: they come from an assistant's computer) and never clears it, because a later visit through a VPN would otherwise bring the text back. A reader who has made no signed-in request since the field shipped is not recognised, and a reader marked on one visit keeps the mark. Neither limit changes without the owner's decision. The one-article EPUB email follows the request it was asked on. Reads that only prepare stored data pass the module's outside-a-request value, which shows the text. As a precaution, the app reader leaves out Listen too.

- Text that ranks or transcribes what a publisher or the reader wrote is out of scope: the content-selection judge, the email-link and readlist filters, and PDF transcription.
- A new surface that shows model-written text reads it through a port that takes this value.
- A new email that Readplace sends on its own and that carries model-written text reads the mark the same way.
- Do not rename the header or cookie: released app builds send them.
- Do not drop either signal while the App Store Connect answer stands.

### A highlight moves only when its passage moved

An article's body is shared by everyone who saves its URL and is replaced whenever a recrawl or refresh commits new canonical content. A highlight is therefore stored as its quote with the text around it and the version it was last placed on, and when the canonical body changes the server re-anchors every highlight by comparing the new body with that version, sentence by sentence. A search for the quote alone cannot tell an edited sentence from a copy of it elsewhere, so the quote search is used only when the older version cannot be read.

- A highlight whose passage was edited follows the edit and is shown as edited, with the words the reader highlighted.
- A highlight whose passage cannot be found again is kept and listed as "Not found in this version". It is never moved to a weaker match and never deleted: a mark that jumps to the wrong passage costs the reader's trust in every other mark.
- Until the re-anchor run for a new body finishes, a highlight placed on the older body reads `pending`.
- The server anchors only against text it rendered itself. It never trusts offsets a client sends or a publisher's own `<mark>` elements; the highlight route tests and the sanitiser tests guard this.
- Each placing rule exists for a measured case, and the domain tests hold that case as a fixture. Change a rule, the similarity threshold or the sentence word cap only with a new measurement, and keep the fixtures passing. The quote search's baseline, on 2026-11-07, was 185 staging highlights over 37 recrawl pairs: 29% anchored in place, 60% moved and 11% not found, every one of those from a single archived page whose versions alternate between two different pages.

### The iPhone app opens a huge book one section at a time

On 2026-12-25 a 564,000-word book took 5.8 s to open in the iPhone app with no highlights and 7.6 to 12.1 s with 1 to 50, because the server rendered the whole book on every open. The web opened the same book in 0.6 to 1.1 s from the section prepared at save time. A live iPhone open of such a book is redirected to the prepared section that holds the reader's saved place, or else to the first (grep the hutch route tests for "one section at a time").

**Owner decision, 2026-12-25.** The owner accepted what this costs on the iPhone: a huge book that was opened but never downloaded does not open offline; a new highlight reaches a downloaded copy only at the next download; a downloaded copy stops opening offline 30 days after its download; and later sections do not load once the connection drops. The app downloads a book again only when its listing version changes, and the version sent to the apps holds no highlight, so a highlight in an unchanged book stays out of the downloaded copy. Only the Obsidian plugin is sent a version that counts highlights (grep the main app for `"obsidian-plugin": true`); do not turn it on for an app without the owner's decision.

| Rule | Why |
|---|---|
| The book's own address answers a live open with a redirect, never a 200, and no script on the page fetches it | The app keeps the downloaded copy under that address, and any 200 replaces it with one section |
| A download (`Sec-Purpose: prefetch`) gets the whole book, unless it is too large for one response | It is the offline copy |
| A book whose first section holds more than half of its text stays whole | The redirect would save nothing |
| Android stays whole | Its section links count the split made for the response limit, which numbers chapters differently from the prepared sections |
| A form sent from a section returns to the section the reader has scrolled to | The page keeps the reader's place only when that section comes back |

### ChatGPT runs the tools OpenAI's scan last published

ChatGPT readers call the tool definitions OpenAI's plugin directory published from its last successful scan of our MCP server, not our live `tools/list`, and the scan runs on an OAuth grant of its own. Changing a tool, the scan's credential, the OAuth code, `ANALYTICS_SALT` or the OAuth table is governed by the [MCP skill](./.claude/skills/mcp/SKILL.md), whose guards refuse the dangerous change and name the approval each needs. The [MCP scanner runbook](./projects/hutch/docs/mcp-scanner-runbook.md) has the operations.

### A DeepSeek dead letter is kept to be redriven

Use the [dead-letter triage skill](./.claude/skills/dead-letter-triage/SKILL.md) for SQS DLQ alarms, investigations and redrives across Readplace.

**Read the row first.** In the 30 days to 2026-10-24 every judge and summary dead letter moved on without a redrive: of 31 judge rows, 27 were ready on 2026-10-24 and 4 had failed again with a parse error, and the 3 summary rows settled. A late redrive is therefore usually stale. Before you redrive a message, read its article row, and delete the message instead when the row has already moved on. SQS cannot edit a message on the way back, so a redrive runs the old command against the row as it is now.

Each queue in the [dead-letter runbook](https://github.com/Readplace/readplace.com/issues/1629) dead-letters into its own `<queue>-dlq`, and nothing consumes it. Where a handler marks, the reader sees today's failure state. The message is the only copy of the work: once the cause is fixed, a redrive lets the handler replace the failed state. The runbook says, queue by queue, what the final receive marks, whether a redrive needs the row read first, and when to delete the message instead. Open it before a redrive (`gh issue view 1629`), and edit it when a change alters what a handler does on its final receive or on a redrive.

- Do not attach a consumer, purge the queue to quiet its alarm, or point the queue back at the shared dead-letter queue, because removing an own dead-letter queue from the Pulumi program deletes it and every message in it.
- The Smart Readlist intake leaves an email's links out because `filter-email-links` judges them for every Smart Readlist that email selected, and a second judgment can file a link the email page says did not fit. The issue has no other judge, so the intake takes it. An email selects a Smart Readlist for its links only when the "What to save" choice on its Gmail sender or custom email saves links (owner decision, 2026-12-10, after a reader asked for link reading to be opt-in per newsletter). Do not match an email's link saves in `match-smart-readlists`, do not judge the issue in `filter-email-links`, and do not select a Smart Readlist for the links of an issue-only email: each gives one save two judges or none, or reads links the reader did not ask for.

### A subscription message older than the row's status does not act

`subscription-events-dlq` holds seven detail types and a redrive cannot pick between them, so a redrive can deliver a fact about a subscription the reader has since replaced, reactivated or re-opened. Every write that moves a subscription row into a status records the second in `statusEnteredAt`, and a message whose envelope `time` is older does nothing (grep for `messagePredatesStatus` and `markCancelledByEvent`). A `SubscriptionCancelled` also does nothing unless the row still holds the subscription the event names, or none when the event names none: the cancel handler publishes it after reading the row, so a reader who resubscribes in that same second would otherwise be left cancelled while paying. A new write that changes a row's status must set it, or stale messages will act on that status. An absent value means the status predates the field and is not a refusal: do not make it required, because armed schedules and old rows both depend on that. `CheckoutCompleted` carries no user, so it reaches the subscription row through the checkout's pending signup, and does nothing once that signup is claimed. It acts on an older status only when the row is already active with that checkout's subscription, which only a failed earlier attempt at the same checkout leaves behind. Redrive this queue with `aws sqs start-message-move-task`, and no row needs reading first.

### A saved-links job dead letter resumes that job

Remove newsletter links, Restore and the count behind them run as one job per reader on the `user-data-jobs-q` queue, which they share with data export and account deletion. On the 12th receive (about 3 hours at a 900 s visibility) the handler marks the job failed, so the inbox line reads failed, publishes `SavedLinksJobFailed`, and still fails the record into `user-data-jobs-dlq`. The message is the only copy of the work, so keep it: do not purge the queue to quiet `user-data-jobs-dlq-alarm`.

A redrive needs no row read first, because the handler reads the reader's job row itself. A resumed job cannot do more than the reader asked. The [dead-letter runbook](https://github.com/Readplace/readplace.com/issues/1629) says what a resumed removal, a restore and the 30-day purge each do; edit it when a change alters any of them.

A remove message queued before 2026-11-27 was confirmed on a page that promised to keep opened and Hand Picked links and every readlist copy. Redriven now, it would take them: delete it instead of redriving it.

### User-facing copy comes from the translation files

Readplace serves en-US today and will add en-AU and other languages. A literal string in a template, view model, email or Siren title cannot be translated, and one key missing from one locale ships a blank or English string to every reader of that locale. Copy therefore lives in the translations workspace package (`pnpm nx show projects` names it; its README table lists each surface and its purpose), whose types make every supported locale carry every key with the same `{name}` placeholders.

| Where | How copy reaches the reader |
|---|---|
| A template | `{{t "page.component.element" name=value}}` — an unknown key fails the render |
| TypeScript, for copy chosen by state | `t()` / `tPlural()` from a translator bound once to the surface, arriving through the template's existing `{{vm.field}}` |

- Never write a literal label, sentence, `aria-label`, `placeholder`, `title`, `alt` or meta description in a migrated surface. The brand name and server-supplied text are not copy to translate.
- Adding or changing a key means deciding its value for every locale in the supported-locale list (grep the package for `SUPPORTED_LOCALES`).
- Values never contain HTML. A sentence split around a link becomes `before` / `link` / `after` keys with the `<a>` kept in the template. Plurals are `one` / `other` sub-keys chosen with `Intl.PluralRules`, used only where the code compared a cardinal count `=== 1`.
- Store a code, never a sentence: a row is shared by readers of every locale.
- Read a locale tag from `DEFAULT_LOCALE` instead of writing `"en"` or `"en-US"`. A tag that is part of a contract (crawler `accept-language`, `en_US_POSIX` date parsing, `localeCompare` sorts) stays as written.
- Every new or changed user-facing string goes into the translation files, including in a surface no copy checker covers yet. A literal string needs the human's explicit approval.
- Each web deployable's `copy.test.ts` runs the copy checker over the directories it lists as migrated and fails on literal copy left in a template. Do not extend a checker's exempt list without the human's approval.

Not translated by design: the home, landing, help, support, terms and privacy prose pages and the import FAQ; store and manifest metadata; admin pages and operator dashboards; MCP and WebMCP text; agent documents (`llms.txt`, `llms-full.txt`, `auth.md`, skills); blog posts; log lines; protocol text such as HTTP reason phrases and JSON-RPC bodies.

### Readplace is advertised as free

Readplace is advertised as "the #1 free read-it-later app" (owner decision, 2026-11-19), on the surfaces listed in the positioning-line rule of [Voice & Copy](./brand-guidelines/voice-and-copy.md). The claim is true only while an account that never pays keeps saving and reading. When the free plan shipped that day, the home title, meta description, structured data, signup and both llms files went on describing a 14-day trial of a paid product.

- A change to what the free plan can do changes the public sentences in the same commit: the free-plan sentences (grep the translations package for "Free to use, with no card"), the free landing page, both llms files and the terms page.
- The wording rules for "free" and "#1" are in [Voice & Copy](./brand-guidelines/voice-and-copy.md).
- "#1" stays out of structured data and store listings.

## Architecture Guidelines

### Brand & Design Guidelines

For colours, typography, voice, and UI conventions, see the [brand guidelines](./BRAND_GUIDELINES.md).

### UI Design and Visual Evidence

These are the design instructions every agent, the [web skill](./.claude/skills/web/SKILL.md) and the [automated reviewer](./.github/workflows/claude-PR-code-reviewer.md) follow. Component specifications (cards, menus, radios, spacing) live in the [brand guidelines](./BRAND_GUIDELINES.md) and are not repeated here.

- **Build from the shared components.** A panel, picker, radio or label takes its look from the component the brand guidelines name (the disclosure card, the menu, `.form-choice`, `.form-field__label`). A page stylesheet adds layout only.
- **Every UI-changing PR shows the rendered state that changed.** A reviewer reads a design change from screenshots, not from CSS. The PR body links committed screenshots at the reviewed revision or attaches captures.

| UI | Evidence |
|---|---|
| Responsive, themed web UI | Phone and desktop, each in light and dark |
| Platform-specific UI (iOS, Android, an extension) | The affected platform |

- **The evidence shows what changed.** A capture of a collapsed panel does not cover its expanded controls; one taken before the last UI commit is stale.
- **Missing, stale or irrelevant evidence is must fix.** The reviewer opens each image, compares it with the component guidance that applies, and does not approve until it is right.

### Web Adapter Conventions

For HTML/CSS/SSR conventions, see the [web skill](./.claude/skills/web/SKILL.md).

### Test Driven Design

For testing conventions and designing testable code, see the [test-driven-design skill](./.claude/skills/test-driven-design/SKILL.md).

### No Cross-Project Relative Imports

Never import from another project using relative filesystem paths (e.g., `../../../../other-project/dist/...`). These create invisible dependencies that bypass the package manager and risk cyclic imports. Extract shared code into a workspace package instead.

```typescript
// BAD - Invisible sideways dependency
const mod = path.resolve(__dirname, "../../../../flights/dist/runtime/test-app");
const { createFlightsTestApp } = await import(mod);

// GOOD - Declared workspace dependency
const { createFlightsTestApp } = await import("flights-test-app");
```

### Filter and Query Testing Strategy

Use integration tests for comprehensive filter/query functionality testing, not E2E tests. Filter logic tests should verify URL parameters produce correct HTML output using supertest + parseHTML.

| Test concern | Test type | Location |
|-------------|-----------|----------|
| Domain Logic | Unit test | `*.test.ts` next to implementation |
| Web Layer | Integration test | `*.route.test.ts` |


E2E tests have ~11s startup overhead per test (browser, server, navigation). Integration tests avoid this overhead while still testing the full server-side flow.

## Coding Style

### Environment Variable Access

Use the two accessors from the workspace package that reads environment variables — one throws when the variable is unset, the other returns undefined when it is unset or empty (`pnpm nx show projects` lists it; its package.json description names both). Never use `process.env` directly. In the examples below, an angle-bracketed name stands for an export of the package just described — read the real name from the package.

```typescript
// BAD - Direct process.env access
const apiKey = process.env.API_KEY;

// GOOD - Required env var (throws if not set)
const apiKey = <required-env accessor>('API_KEY');

// GOOD - Optional env var
const proxyUrl = <optional-env accessor>('HTTPS_PROXY');
```

**Never default missing environment variables.** Always use the required accessor and let the process fail if a variable is not set. Do not use the optional accessor with a fallback (e.g., `<optional-env accessor>("KEY") ?? ""`) to work around CI environments missing secrets. Instead, ensure the CI environment provides the variable. Silent defaults complicate debugging and create behaviour that takes longer to diagnose.

**Exception:** Playwright config files (`playwright.config.*.ts`) must use `process.env` directly. Importing either accessor causes the playwright process to load the env package outside V8 coverage instrumentation, creating uncovered function entries that break the 100% function coverage threshold.

### Logging

Use the logger interface from the shared logging package — the one that also exports a console-backed implementation and a no-op implementation (`pnpm nx show projects` lists it) — for all logging. Never use raw `console.log`/`console.error` in application code. In composition roots, build the logger from the package's console-backed implementation.

```typescript
// BAD - Raw console
console.log("[recovery] Starting…");

// GOOD - the shared logger
const logger = <build shared logger>(<console-backed logger>);
logger.info("[recovery] Starting…");
```

Deployed code never logs an email address: a reader's, an inbox address or a newsletter sender's. Log an id that does not contain it, such as the user id, or the stored email's key when no reader was found. In the 30 days to 2026-12-23, 77 production log lines held an inbox address. A clean-up on 2026-09-16 had replaced addresses with user ids in other modules, and no test failed, because the handler's tests passed the no-op logger. The shared logger now refuses, at compile time, a value whose type carries its never-logged tag (grep the logging package for `never log this value`), so give that tag to every new type or event field that holds an address. The compiler cannot see an address in a plain string, a message, a nested object or a key built from one, and the package's typed JSON-line logger (grep it for `fromJSON`) refuses nothing: do not log an address in any of those ways, and do not widen a tagged value to get past the refusal.

**Swift:** route logging through `os.Logger` (with a subsystem/category) and mark sensitive interpolations `privacy: .private`; raw `NSLog`/`print` is the equivalent of raw `console.log`. Never log credentials, tokens, or user PII (e.g. saved URLs / reading history).

### Comments

Comment policy — when a comment may exist, the human-approval gate that must be cleared *before* one is written, the allowed formats, and the *why*-not-*what*/*how* rule — lives in the [code-comments skill](.claude/skills/code-comments/SKILL.md). Default stance: prefer code that explains its own why (a clearer name, a type, an `assert`, a test); remove comments freely and more often than you add.

### Unused Variables

Use underscore prefix (`_`) to indicate intentionally unused variables. Biome is configured to allow this.

### Runtime Validation with Zod

Use [zod](https://zod.dev/) for validating external input at system boundaries (HTTP requests, external API responses). Do NOT use zod for internal function parameters already typed by TypeScript.

| Method | Use case |
|--------|----------|
| `.safeParse()` | User-facing validation |
| `.parse()` | Invalid data indicates a bug |
| `z.infer<>` | Derive TypeScript type from schema |

**Swift:** the analog is `Codable`/`Decodable` decoded at the boundary with `JSONDecoder().decode` — return `nil`/throw on malformed input rather than force-decoding. Model evolving wire fields as optionals so one bad entity doesn't fail the whole decode.

### Prefer Wrappers Over Global Modifications

When extending functionality (e.g., adding proxy support to fetch), create a wrapper module that exports a decorated version as the default export.

```typescript
// BAD - Modifying global
globalThis.fetch = createProxyFetch();

// GOOD - Wrapper module with same interface
// fetch-with-proxy.ts
export default createProxyFetch();
```

### No Design Pattern Names in Identifiers

Use domain-focused names, not implementation-pattern names.

```typescript
// BAD
interface BookingRepository { ... }
class BookingService { ... }

// GOOD
type SaveBooking = (booking: Booking) => Promise<void>;
type FindBookingById = (id: BookingId) => Promise<Booking | undefined>;
```

**Swift:** SwiftUI/UIKit platform vocabulary — `View`, `ViewModel`, `ViewController` (a `UIViewController` subclass is framework-mandated) — is an allowed exception. The rule still applies to discretionary domain types: prefer a domain name or free functions over `…Service`/`…Manager`/`…Factory`/`…Repository`.

### Named Parameters Over Positional When Types Repeat

When a function signature has 2 or more consecutive parameters of the same type (e.g., `(string, string)` or `(number, number)`), use a named parameter object instead. Positional arguments of the same type are easy to swap by accident (connascence of position is weaker than connascence of name).

```typescript
// BAD - Two consecutive strings are easy to swap
type CheckIn = (passengerRef: string, flightNumber: string) => Promise<CheckInResult>;
await bookings.checkIn("PNR123", "QF1");

// GOOD - Named parameters prevent accidental swaps
type CheckIn = (passenger: { passengerRef: string; flightNumber: string }) => Promise<CheckInResult>;
await bookings.checkIn({ passengerRef: "PNR123", flightNumber: "QF1" });
```

This does NOT apply when the types differ (e.g., `(string, number)`) or when there is only one parameter.

### Prefer Compile-Time Constraints Over Runtime Validation

When a value has a known finite set of valid options, use TypeScript's type system to make invalid states unrepresentable at compile time. Only fall back to runtime validation when the value comes from outside the type system (user input, external APIs).

```typescript
// BAD - Runtime assert for something the type system can enforce
const mode = <required-env accessor>("PERSISTENCE");
assert(mode === "prod" || mode === "development");

// GOOD - Constrained at compile time via generic
const mode = <required-env accessor with the "prod" | "development" generic>("PERSISTENCE");
// mode is typed as "prod" | "development" — no assert needed
```

### No Default Noop Logger in Production Code

Never default a logger dependency to the no-op logger in production code. A missing logger silently swallows errors and makes debugging impossible. Always require the caller to pass a logger explicitly. Use the no-op logger only in test code where logging output is intentionally suppressed.

```typescript
// BAD - Silent failure in production
function createWidget(deps?: { logger?: <logger interface> }) {
	const logger = deps?.logger ?? <no-op logger>;
}

// GOOD - Logger is required
function createWidget(deps: { logger: <logger interface> }) {
	const logger = deps.logger;
}

// GOOD - the no-op logger in tests
const widget = createWidget({ logger: <build shared logger>(<no-op logger>) });
```

**Swift:** same rule — require the caller to pass the logger (e.g. `os.Logger`) rather than defaulting one internally; a silenced logger hides failures identically in any language.

### Use `assert` for Runtime Invariants

Use `assert` from `node:assert` for runtime invariant checks instead of `if`/`throw`. Assert is more concise, communicates intent clearly, and integrates with coverage tooling (no uncovered branches for the truthy path).

```typescript
// BAD - Verbose, creates coverage branches
if (!entity.properties) {
	throw new Error("Server response entity missing properties");
}

// GOOD - Concise, clear intent
import assert from "node:assert";
assert(entity.properties, "Server response entity missing properties");

// GOOD - Strict equality in test code
import assert from "node:assert/strict";
assert.equal(actual, expected, "Values should match");
```

Use `assert` from `node:assert` in production code (non-strict, allows falsy checking). Use `assert` from `node:assert/strict` in test code for strict equality semantics.

**Swift:** use `assert` (debug-only) or `precondition` (also fatal in release) for invariants instead of ignoring an impossible-failure path; prefer `precondition` when the check must hold in shipped/sideloaded builds (e.g. the `SecRandomCopyBytes` status, a required `UserDefaults(suiteName:)`). `guard … else { throw }` remains correct for recoverable / external-input failures.

### No Default In-Memory Implementations

Never default a dependency to an in-memory implementation in production code. All dependencies MUST be mandatory and the in-memory or production implementations are explicitly set at the entry point (composition root). In-memory implementations are for tests only.

```typescript
// BAD - Silent fallback to in-memory
function createWidget(deps: { store?: Store }) {
	const store = deps.store ?? initInMemoryStore();
}

// GOOD - Store is required
function createWidget(deps: { store: Store }) {
	const store = deps.store;
}
```

**Swift:** inject the real store at the composition root; do not silently fall back to a degraded one (`UserDefaults(suiteName:) ?? .standard`, an internally-constructed `URLSession.shared`, or a credential store newed up at the use site). An injectable `init(...)` seam is for tests only.

### Branded Types for Domain IDs

Use branded types to prevent mixing up identifiers.

```typescript
type BookingId = string & { readonly __brand: 'BookingId' };
type PassengerId = string & { readonly __brand: 'PassengerId' };
```

**Swift:** the analog is a single-field wrapper struct — `struct BookingId: Hashable { let raw: String }` — instead of a raw `String`. Especially valuable for two same-typed fields that are easy to transpose (e.g. an access token vs a refresh token).

### Avoid TypeScript Type Assertions (`as`)

Do not use `as` to cast types. Type assertions bypass the compiler and create weak connections between modules — if a type changes upstream, `as` silently hides the mismatch instead of producing a compile error.

```typescript
// BAD - Assertion hides type mismatches
const passengerId = rawValue as PassengerId;
const item = dbResult.Item.seat as string;

// GOOD - Validated factory with Zod + infer
const PassengerIdSchema = z.string().brand<'PassengerId'>();
type PassengerId = z.infer<typeof PassengerIdSchema>;
const passengerId = PassengerIdSchema.parse(rawValue);

// GOOD - Zod schema at system boundary (DynamoDB, HTTP, etc.)
const BookingRow = z.object({
  id: BookingIdSchema,
  seat: z.string(),
  // ...
});
function fromItem(item: Record<string, unknown>): Booking {
  return BookingRow.parse(item);
}

// BAD - Faking a partial object with `as`
function fakeSeatMapResponse(): Response {
  return { status: 200, ok: true } as Response;
}

// GOOD - Partial<T> makes the subset explicit
function fakeSeatMapResponse(): Partial<Response> {
  return { status: 200, ok: true };
}
```

**Allowed exceptions:**

| Exception | Reason |
|-----------|--------|
| `as const` | Not a type assertion — narrows literal types |
| Isolated Node.js API wrappers (e.g., `promisify(scrypt)` returning `Buffer`, the required-env accessor's generic) | The `as` is already contained in a single wrapper function with no better alternative from the type definitions |
| A test fake bound to an existing signature (e.g. a `fetch` fake that must satisfy `typeof fetch` → `Promise<Response>`, as in [Tests Simulate Explicit HTTP Statuses](#tests-simulate-explicit-http-statuses)) | `Partial<T>` is not assignable where the full type is required, so the cast is forced. Still prefer `Partial<T>` whenever you control the return type, as in the `fakeSeatMapResponse` example above |

**Swift:** the analog of `as` is force-cast `as!`, force-try `try!`, force-unwrap `!`, and `fatalError` — all bypass the compiler. Use `guard let … else { throw }` / `as?` for anything from external input (user-typed URLs, network bodies). Allowed, mirroring `as const` / isolated-wrapper above: force-unwrapping a compile-time-constant literal, and Apple's implicitly-unwrapped delegate parameters (e.g. `WKNavigation!`), which are framework-defined, not your assertions.

### Tests Simulate Explicit HTTP Statuses

A test fake that answers HTTP takes the actual status the test wants to simulate — never a boolean the fake maps to a status. `ok ? 200 : 403` hides which failure is under test and cannot express a second failure class without another flag.

```typescript
// BAD - the boolean hides the simulated status
function fakeTimetableFetch(body: Buffer, ok = true) {
	return async () => ({ ok, status: ok ? 200 : 403 }) as Response;
}

// GOOD - the caller states the status; ok derives from it like a real Response
function fakeTimetableFetch(body: Buffer, status = 200) {
	return async () => ({ ok: status >= 200 && status < 300, status }) as Response;
}
```

## CLI Commands

### New Commands Require Approval

Never add a new command — a `package.json` script, a `scripts/*.js` entry point, or an nx target — without explicit human approval. Propose it and wait; if it is refused, the change ships without it.

```jsonc
// BAD - a new script added unprompted
"refresh-seat-maps": "node scripts/refresh-seat-maps.js",
```

### AWS Accounts

Name the account on every command: staging is `--profile hutch-staging` and prod is `--profile hutch-production` (both `ap-southeast-2`). A machine's default credentials can reach neither: on 2026-11-09 one developer machine's defaults belonged to an unrelated, empty account. Node scripts must also unset `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`AWS_SESSION_TOKEN`, which take precedence over `AWS_PROFILE`.

### Prefer Longhand Parameters

Always use longhand (full) parameter names in CLI commands for clarity.

```bash
# GOOD - Self-documenting
livereload src --exts html,css,ts --wait 500

# Avoid - Requires API knowledge
livereload src -e html,css,ts -w 500
```

## Test Runner Logging

When logging test phase transitions (e.g., "Running unit tests", "Running E2E tests"), prefix with the project name so it's clear which project is running when multiple projects run together.

```javascript
// BAD - Ambiguous in monorepo output
console.log('\n=== Running E2E tests ===\n')

// GOOD - Clear which project is running
console.log('\n=== Readplace - Running E2E tests ===\n')
```

## Code Coverage

### Coverage Over Legibility

100% code coverage is more important than code legibility. When a code path cannot be exercised by tests — whether due to V8 engine instrumentation quirks (e.g., `??` creating unreachable branches) or because the fallback is unreachable by design — remove the dead code OR rewrite it to eliminate the untestable path. Do not leave dead fallbacks in place and lower thresholds to accommodate them.

```typescript
// BAD - ?? creates a V8 branch for a null case that never happens
const wrapper = document.querySelector("div") ?? document.documentElement;

// GOOD - assert eliminates the untestable branch (no V8 branch in caller)
const wrapper = document.querySelector("div");
assert(wrapper, "parseHTML('<div>...') must produce a <div>");
```

When V8 coverage instrumentation requires restructuring code, make those changes with explanatory comments linking to verified online resources.

### No Coverage Ignore Comments

Coverage ignore comments (`/* c8 ignore */`) are forbidden unless explicitly approved. Instead, restructure code to eliminate untestable branches.

```typescript
// BAD - hiding untested code
/* c8 ignore start */
if (value === null) { return defaultValue }
/* c8 ignore stop */

// GOOD - assertion fails fast
assert(value !== null, 'Value must not be null')
```

### Allowed `c8 ignore` Cases

When `c8 ignore` is necessary, use inline comments — do NOT add individual files to `enforce-coverage.config.js` `extraExcludePatterns`. Config excludes are for whole directories (e.g., `src/infra/**`).

**Thin AWS SDK wrappers** tested via integration tests (not Jest): use whole-file `/* c8 ignore start/stop */` with a reason.

```typescript
/* c8 ignore start -- thin AWS SDK wrapper, tested via integration */
export function initS3PutObject(deps: { client: S3Client; bucketName: string }) { ... }
/* c8 ignore stop */
```

**CI-only retry callbacks** that never fire during a passing local run:

```typescript
retryHook: /* c8 ignore next */ async (page) => { await page.reload() },
```

**V8 async function artifacts**: `await` and `return` statements in `async` functions create V8 continuation branches that no test can exercise — they are runtime state machine internals, not logical code paths. Use `/* c8 ignore next */` on the specific line.

**V8 block coverage phantoms**: V8's bytecode-level block coverage creates zero-count sub-ranges inside executed code. These appear as uncovered branches in c8/v8-to-istanbul output even though the code runs. Common triggers: `||`/`&&` continuation counters, `for...of` iterator protocol, ternary `?:` combined with `||`. Code restructuring only moves the phantom — it does not eliminate it. Use `/* c8 ignore next */` with a reference to [bcoe/c8#319](https://github.com/bcoe/c8/issues/319) and [V8 block coverage design](https://v8.dev/blog/javascript-code-coverage). Where possible, use `assert` to replace `||` fallbacks that guard against `null`/`undefined` — this eliminates real uncovered branches (the assert's branch lives inside the assert function, not in the caller's V8 block coverage).

### Never Add Excludes or Ignore Patterns to Coverage, Lint, Knip, etc. Without Approval

Never add exclude patterns to any `enforce-coverage.config.js` or `enforce-coverage.config.base.js` including knip, biome, etc. without explicit human approval. When coverage fails because a file needs to be excluded, present the situation and ask before adding the pattern.

## CI/CD Guidelines

### Always Verify Changes with `pnpm check`

Run `pnpm check` (or `pnpm nx run <project>:check` for a single project) to verify changes. Do NOT run lint, type-check, tests, coverage, knip, or unused-css individually — the `check` target already composes all of them under one nx invocation, mirrors what the pre-commit hook runs, and uses the same nx cache. Reaching into the underlying tooling separately wastes time, gets different cache hits than the hook does, and can mask mismatches between local verification and the pre-commit run.

```bash
# GOOD - one command, matches the pre-commit hook
pnpm check

# GOOD - single project
pnpm nx run <project>:check

# BAD - bypasses the meta-target, drifts from the hook
pnpm exec tsc --noEmit
pnpm exec biome lint src
pnpm nx run <project>:test-with-coverage
```

Use individual nx targets only when `pnpm check` has already surfaced a specific failure and you're isolating that one task while debugging.

### Verify Infrastructure Changes with `pnpm check-infra`

After any infrastructure change — a Pulumi program (anything under an `infra` directory), a `Pulumi.*.yaml` stack config, a shared infra component, or a deploy input that alters a built artifact (e.g. the OCR `Dockerfile`) — run `pnpm check-infra` and confirm the preview is the diff you intend: no unexpected replace, delete, or drift. Do this before pushing. For a single stack, `pnpm nx run <project>:check-infra`.

`pnpm check` does not preview infrastructure, by design: it must stay credential-free so fork-PR CI can run it with no cloud secrets.

### Never Bypass Git Commit Hooks

Never use `--no-verify` without explicit human approval. If hooks fail:
1. Investigate the failure
2. Fix the underlying issue
3. Ask the human if you cannot fix it

See the [git-commit skill](./.claude/skills/git-commit/SKILL.md) for pre-commit hook failure diagnostics.

### Commit Directly to Main

Commit and push directly to `main`. Do not create a feature branch unless a human explicitly approves one for a specific change. This overrides any default behaviour that branches off the main branch before committing — the standing instruction is that every commit lands on `main` unless a human says otherwise.

### Every commit on main is Verified

Every new commit on `main` must show as Verified on GitHub (owner requirement, 2026-12-26). That day 3,416 of its 4,568 commits were unsigned, because local git had no signing set up and its configured GPG key had expired in January 2025. Branch protection now refuses a push that holds an unsigned commit. The older commits stay unsigned: signing them would rewrite history.

- Local commits are signed with an SSH key through the global git config (`gpg.format`, `user.signingkey`, `commit.gpgsign`). GitHub must hold that key as a **signing** key, which is registered separately from the login key.
- Never pass `--no-gpg-sign` or turn the protection off to get a push through. Fix the signing set-up, then re-sign the unpushed commits with `git rebase --force-rebase origin/main`.
- Land a PR with a squash merge on GitHub, which signs the result. A PR branch merged locally carries its unsigned commits with it. `gh pr merge` needs `--admin` when the branch holds an unsigned commit; the [merge skill](./.claude/skills/merge-github-prs/SKILL.md) has the command.

### Unrelated Small Changes Ship as Their Own PR

A small cleanup or refactor that is unrelated to the change being worked on — a stale comment fix, a rename, a drive-by simplification — must not ride the working diff. Send it as its own PR via the GitHub API (`gh pr create`) so the main change stays reviewable and the cleanup lands on its own merits.

## Agent Workflows and Model Selection

### Learnings go where every instance reads them

Never save a learning to an agent's local memory, the per-machine auto-memory directory. Other sessions, other machines and CI's `@claude` runs never see it, and nobody reviews it. A guideline, a clarification or a correction a human makes goes into CLAUDE.md, a skill, a runbook, or the code itself (a test, a type, a name), so every instance gets it.

### Quote the "All" readlist when talking to a human

In messages, reports and summaries, write the readlist as the "All" readlist, quoted, never a bare All: a bare All reads as the word, not the readlist (owner request, 2026-11-22). This is how agents talk; product copy follows [Voice & Copy](./brand-guidelines/voice-and-copy.md).

### Workflows are opt-in and sized to the task

A multi-agent workflow spawns many agents at once, and the tokens they burn are the human's to spend. Run one only when the human asks for it in their own words, invokes a skill or command that calls for one, or has turned ultracode on for the session. A task that would merely go faster in parallel is not a request for a workflow: do it inline, or delegate the independent parts to single subagents and relay what they find.

When a workflow is warranted:

- Give every agent a brief that stands alone — the goal, what is already ruled out, and where to look — because the brief is the only context it has.
- Keep each agent's scope narrow enough that its report can be checked, not just trusted. An agent handed a hypothesis tends to return it confirmed.
- Never run the same work inline that a spawned agent is already doing; wait for the result.

### A limit pauses a workflow; it never restarts one

In the week to 2026-10-31, 39 workflow sessions on one machine accounted for 99% of what it spent, and 87% of that went to the agents they spawned. 639 of those 2,193 agents — 42% of the agents' spend — were started by "rerun everything that did not complete, the limit is reset" prompts. In the week to 2026-11-20, 24 of the 29 launches that followed a limit with agents unfinished passed a run id, but 5 of those were refused because the run was still running, and one launch without a run id started 188 agents beside such a run.

- A run that a limit or a kill left with unfinished agents is relaunched with its run id (`resumeFromRunId`) and the same script and `args`, before anything else changes. A run that hit a limit can still be running, and a resume of it is refused: stop it (`TaskStop`) first. Only a resume returns every finished agent from the cache: an edit re-runs the first changed `agent()` call and every call after it, so a change that cannot wait goes below the last finished call.
- Read the run's journal first; a finished agent's result is already there. A run whose every agent returned has nothing to resume.
- Every agent writes its findings to the file its brief names as it goes, before the summary it returns, so the work a limit kills is on disk.
- Before a workflow starts, check `/usage`. A Fable phase does not start above about three quarters of the 7-day limit: it waits for the reset, or runs on Opus 5.5 after the approval the model table requires.

### An agent is sized to finish inside one context

An agent that compacts has lost its brief and the findings it had not yet written down; what it costs is the result that then has to be redone. In the week to 2026-10-31, 16% of agents compacted and spent 41% of all agent tokens. A 30-call budget in each brief cut the 90th-percentile agent from 104 calls to 29, yet in the week to 2026-11-08 12% still compacted, half of them within 11 calls. They ran out of tokens, not calls: every one was an Opus agent whose context compacted at about 155k tokens, 52k of them held before its first call, and 88% had taken in a tool result of 20k characters or more, most often a whole-file read.

- A brief budgets reading as well as calls. It names the files and line ranges the work needs, and a scope that needs more than about 80k characters of tool output is split before launch: in the three weeks to 2026-12-04, 10 of the 3,978 agents that took in less compacted, against 185 of the 956 that took in more. Whoever writes the brief adds up the sizes of the files and ranges it names, because a stated budget does not hold an agent to it: in the week to 2026-12-17, 64 of the 83 agents told to stay under 80k passed it. It also states a call budget — about 30 — and an exit rule: when the budget is spent, write what was found and what is left to the named file, and stop. The orchestrator gives what is left to new agents; it never lets one agent run on.
- A brief that fans out over many items runs on a few first, and the rest start only after those have finished and been checked: in the week to 2026-12-17 one run started 16 agents in its first minute, all 40 of its agents passed 80k characters, and it held half of the week's 42 compactions. A trial agent that passed 80k, or whose transcript holds a `compact_boundary` record, means the scope is too large: split it before the rest start.
- A brief points at files and sections and says what to grep for. It never carries a plan, a document, data or another agent's output: a later stage, the judge included, gets the path of the file an earlier agent wrote, not the value it returned. A workflow script assembles briefs where nobody reads them, so it passes every prompt through one function that logs and refuses any over 20,000 characters. 425 briefs exceeded that in the week to 2026-10-31 and 20 in the week to 2026-11-08, all 20 built by a script, and every pasted character is cached again for each agent that receives it.
- An agent sizes a file before reading it, reads by range, batches its shell commands, and keeps each tool result under about 20k characters with `head`, `grep` or a redirect to a file. Every tool call sends the whole context again.
- A read-only stage — locate files, list call sites, summarise a document — runs as the Explore agent type (`agentType` in a workflow script, `subagent_type` in the Agent tool), which skips CLAUDE.md, about 20k tokens, and runs Opus 5.5 at low effort. No Explore agent compacted in the week to 2026-11-08, and 82% of the agents that did had made no edit.

### Which model for which work

Current as of 2026-11-01. Pick by the kind of judgment the step needs, not by what is cheapest or newest; a human's explicit choice for a task overrides this table.

| Work | Model | Effort | Why |
|---|---|---|---|
| Locating and reporting — finding files, listing call sites, summarising a document | Opus 5.5, as the Explore agent type | low | The answer is what the search returns; reasoning effort adds thinking to every call and nothing to the result |
| Coding tasks — writing or editing code, tests, fixes, refactors, running `pnpm check` | Opus 5.5 | medium | Fast, capable at well-specified implementation, and cheaper than a reasoning-tier model for work the tests will verify |
| Checking a claim against the code — does the module do what the finding says, does the reproduction reproduce, does the test fail without the fix | Opus 5.5 | medium | The check is implementation-grade work with a yes-or-no answer; the judgment it feeds is the Fable call |
| Complex reasoning and decisions — architecture choices, root-cause analysis across a pipeline, security judgments, ambiguous trade-offs, judging another agent's plan or findings | Fable 5.2 | xhigh, named on the call | Mythos-class reasoning is what catches the subtle failure; a cheaper model's confident wrong answer costs more than the tokens saved |

The split applies to delegated work too: a subagent or workflow step that implements a decision runs on Opus 5.5 at medium effort, and the step that makes the decision runs on Fable 5.2 at xhigh effort. When one task mixes both — a decision that is then implemented — make the decision first on Fable, then hand the implementation to Opus with the decision written into its brief.

A workflow makes one Fable call per question it has to answer: the judge. The stages that gather what the judge weighs — the analyst, the skeptic, the reproduction — run on Opus. In the week to 2026-10-31 thinking was 21% of everything spent and Fable agents 20%; one script ran four Fable agents per plan (an analyst, two skeptics and a judge) across ten plans, and 146 workflow calls named Fable without an effort, so each inherited the session's `xhigh`. Name the effort on every delegated call: an unnamed one inherits whatever the session runs at.

If Fable is unavailable or has hit the limit, Use Opus 5.5 Max in its place instead after user's approval asked via the Ask tool.

### Delegated agents never run the full check

`pnpm check`, a project's full `check` and the pre-commit hook are the heaviest work in the workspace: hutch's `check` alone runs its coverage shards six at a time on the 18-core machine, each a jest process of about a gigabyte, then its Playwright suite in Docker. The machine that runs them locally also hosts the self-hosted CI runners: two OrbStack runners, one that runs `web-tests` and one that runs only the `@claude` listener, and the macOS runner whose Visual Review loads an ~18 GB vision model (the [macOS runner README](./.github/runner/macos/README.md)). On 2026-10-18 an implementer agent and a reviewer agent each ran full checks while another session checked 15 worktrees, and memory reached about 56 GB on a 48 GiB machine. Later that day a single local hook that overlapped CI's `web-tests` and Visual Review left 4% of memory free.

- Never brief a subagent or workflow step to run `pnpm check`, a project's full `check`, or a `git commit` that fires the hook. The session that spawned the agents runs the one full check once their changes are in; an agent fixing a failure that check surfaced re-runs only the failing test.
- At most two heavy tasks run on the machine at once. A heavy task is a `pnpm check`, a project's full `check`, a `git commit` whose pre-commit hook runs the check, or a CI job on one of the self-hosted runners (`web-tests` on the OrbStack CI runner, a listener run on the OrbStack listener runner, the Visual Review on the macOS runner); a GitHub-hosted job is not on this machine and does not count. Count the ones already running and start yours while the count is below two: one running is fine. A rerun of a failed CI job is yours to start, so it waits for the same count. Each busy self-hosted runner counts as one (`gh api repos/{owner}/{repo}/actions/runners`), and each other session's running check counts as one by its `nx` root process, not the jest and Playwright children it spawns (the process list shows them). A cap of three replaced an idle-machine rule on 2026-11-06: the machine idles for seconds to a minute between checks, so sessions that waited for it found it busy again by the time they started, and queued while there was room to run. The cap became two after the night of 2026-12-26: four `web-tests` attempts failed on 10-second test limits in tests their changes did not touch, each while three or more heavy tasks ran, three of them reruns, and the same commits passed later. Four of the five attempts that ran beside a single local check passed. Two at once can still time out, as one local commit did that night, but do not go back to waiting for `web-tests` to finish: it ran for 6.5 of 7.2 hours and its longest gap was under 14 minutes. A `@claude` listener run starts the check its prompt asks for without waiting: on its own OrbStack runner it holds that runner's only job slot.
- On a machine with 16 or more cores, hutch's unit phase runs a third of the cores as concurrent shards (the main app's test-run configuration, which gives each test phase its shard counts). That share was set for a cap of three and stays under the cap of two, because no larger share has been measured. On 2026-12-22 two checks in different checkouts overlapped twice while each started 14 shards; hutch's tests timed out in both pre-commit hooks (136 and 308 timeouts) and the load average reached 765.

### Gmail settings under browser automation open from the Inbox

A browser-automation session that loads a Gmail settings URL directly can get a degraded settings page. On 2026-11-08, `#settings/fwdandpop` opened cold showed a plain text box where "Add a forwarding address" should be, and saving it answered "Invalid forwarding address". Saving an already-verified address there can also switch on forward-all. Load the Inbox first, then open Settings from inside the app. The proper forwarding controls then appear.

## Architecture

### Project Structure

Monorepo at the repository root; `pnpm nx show projects` is the authoritative list of projects. The main application (the project that mounts the import commit route `/:id/commit` — grep for it) keeps its source under `src/`, in two directories:

- `src/runtime/` — Application code (Express SSR app and Lambda entry points)
- `src/infra/` — Infrastructure as Code (Pulumi)

New workspace packages and projects start from `pnpm generate-package` and
`pnpm generate-project`: they emit the standard config set, including the
package/project difference in whether jest and knip extend the root bases.

### Runtime vs Infra Code

A module belongs under an `infra` directory only if it imports Pulumi. Everything else belongs under `runtime` — including Lambda entry points and composition roots that wire dependencies but have no test-worthy logic. Nothing outside `infra` should import from `infra`.


<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

## General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Prefix nx commands with the workspace's package manager (e.g., `pnpm nx build`, `npm exec nx test`) - avoids using globally installed CLI
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax


<!-- nx configuration end-->
