# Saving a private link before resolving its destination

This snapshot records the 18 December 2026 changes relative to `a1676d0ef` (16 December), which increased the resolver timeout to 60 seconds. Integration with `2635b51df` preserves the size check on user article keys.

An accepted link must remain available even when its publisher, redirect service or parser fails. A reader can open the original from a fresh session, move the entry between readlists or remove it before enrichment finishes. The save boundary is a successful owner write. A worker may improve the saved item later.

## Legend

Gold marks the changes to link saving. A solid arrow shows normal processing. A dashed arrow shows a data dependency or a failure path. Each diagram has an editable BPMN model and a PNG rendering.

![Legend](diagrams/legend.svg)

[BPMN image](diagrams-bpmn/legend.png) · [Editable BPMN](diagrams-bpmn/legend.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart LR
  A[Command]:::command --> B[System]:::system
  B --> C([Event]):::event
  C --> D[Policy]:::policy
  B -.-> E[(Store)]:::store
  F[(Queue)]:::queue -.-> G[(Dead letter queue)]:::dlq
  H[Changed in this worktree]:::new
  classDef command fill:#a6d8ff,stroke:#1e6fb8
  classDef system fill:#fff2a8,stroke:#a08a00
  classDef event fill:#ffb976,stroke:#a85800
  classDef policy fill:#d6b8ff,stroke:#6b3fb0
  classDef store fill:#b8e8c5,stroke:#2f7a45
  classDef queue fill:#e8e8e8,stroke:#666
  classDef dlq fill:#f8c8c8,stroke:#a83434
  classDef new fill:#ffd24c,stroke:#a0660b,stroke-width:3px
```

</details>

## 1. Persist the link

[Web and Siren](../../projects/hutch/src/runtime/web/pages/readlist/readlist-save.page.ts), [MCP](../../projects/hutch/src/runtime/web/mcp/mcp-save-link.ts), imports and [Inbox](../../projects/inbox/src/runtime/domain/inbox/save-inbox-link.ts) apply the admission rules of their surface. The stored identity lookup can resolve a previously verified alias. For a limited account, the [daily allowance check](../../projects/hutch/src/runtime/web/pages/readlist/daily-save-allowance.ts) first reads the available capacity. The [membership transaction](../../src/packages/article-store/src/dynamodb-commit-membership.ts) conditionally adds one to the counter when it creates the owner’s entry. An unsuccessful transaction leaves the slot free for any link. A new tracker keeps its charge when it merges into a previously saved destination. A pre-authorised upload reserves its slot when issued and completes without a second charge. Views that trigger a crawl use their existing reservation policy.

![A reader saves a link](diagrams/save.svg)

[BPMN image](diagrams-bpmn/save.png) · [Editable BPMN](diagrams-bpmn/save.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TD
  A["Save link • web, Siren, MCP, import or Inbox"]:::command --> B["Validate URL, account and applicable allowance"]:::system
  B --> C{"Admitted?"}:::policy
  C -->|No| D["Return refusal or keep ungranted selections"]:::policy
  C -->|Yes| E["Read known aliases and unwrap locally"]:::system
  E --> F{"Destination known?"}:::policy
  F -->|Yes| G["Ordinary article acceptance"]:::system
  G --> H[("Shared article and owner memberships")]:::store
  F -->|No| I["Commit private save and submission together"]:::new
  I --> J[("User articles • All and requested lists")]:::new
  I --> K[("Submission keyed by owner and attempt")]:::new
  I -.->|Commit failed| L["Report storage failure"]:::policy
  I --> M(["LinkQueuedEvent"]):::event
  G --> M
  M --> N["Inbox saved-link projection"]:::system
  H --> O["Return saved handle or complete import item"]:::system
  J --> O
  J --> P["Owner can open original or delete now"]:::new
  K --> Q(["DynamoDB stream INSERT"]):::new
  Q --> R["smart-readlist-intake validates owner and attempt"]:::new
  R --> S["SubmitLinkCommand"]:::new
  R -.->|Dispatch fails repeatedly| T[("Stream failure queue and alarm")]:::dlq
  G -->|Known Inbox link| S
  G -->|New ordinary web link| U["SaveLinkCommand"]:::command
  classDef command fill:#a6d8ff,stroke:#1e6fb8
  classDef system fill:#fff2a8,stroke:#a08a00
  classDef event fill:#ffb976,stroke:#a85800
  classDef policy fill:#d6b8ff,stroke:#6b3fb0
  classDef store fill:#b8e8c5,stroke:#2f7a45
  classDef queue fill:#e8e8e8,stroke:#666
  classDef dlq fill:#f8c8c8,stroke:#a83434
  classDef new fill:#ffd24c,stroke:#a0660b,stroke-width:3px
```

</details>

For an unknown destination, [bookmark acceptance](../../src/packages/save-article/src/save-article-from-url.ts) sends the original link, save attempt, provenance, save time, personal selection and requested readlists to [DynamoDB](../../src/packages/article-store/src/dynamodb-saved-bookmark.ts). A transaction writes the private membership rows and a serialized submission. The private key is derived from the owner and submitted resource identity. The shared article key remains available to record a verified alias. The application can return the saved handle once this transaction succeeds. Failed notification delivery leaves the save intact. A provider without durable submission support uses the direct publish path.

The [stream consumer](../../projects/hutch/src/runtime/domain/readlist/smart-readlist-intake-handler.ts) validates the submission against the owner and attempt in its key. The INSERT mapping reads batches of ten and reports failed sequence numbers. It bisects failed batches and retries up to three times. A persistent dispatch failure reaches the stream failure queue and alarm. The private submission remains available for investigation. After the three eight-minute receive windows, a [queue or reader lookup](../../projects/hutch/src/runtime/providers/recover-pending-bookmarks.ts) can reissue up to three pending submissions on a page. A conditional update of the unchanged submission reserves the next 24 minutes for one sender. A failed recovery leaves the card readable and the submission available for another attempt. Ordinary article INSERTs retain the smart readlist path. A configured, eligible definition triggers matching. Private bookmark and submission keys bypass matching until a canonical save exists.

## 2. Resolve and reconcile

The [EventBridge contract](../../src/packages/infra-components/src/events.ts) adds optional `bookmarkCommitted` and `pendingCapture` details. Existing direct submissions can omit both. The [submit-link handler](../../projects/save-link/src/runtime/domain/submit-link/submit-link-command-handler.ts) accepts authenticated submissions. A legacy wrapper first receives a private save. Direct Inbox links with a known destination already have an owner membership when submitted. The anonymous public viewer has its own crawl command and never creates an owner bookmark. A malformed envelope, inline raw HTML or anonymous payload sent to this handler goes through its error path.

![Resolving a saved link](diagrams/resolve.svg)

[BPMN image](diagrams-bpmn/resolve.png) · [Editable BPMN](diagrams-bpmn/resolve.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TD
  A["SubmitLinkCommand"]:::command --> B[("submit-link-q")]:::queue
  B --> C["Check owner, attempt, URL and standing"]:::system
  C --> D["Ensure legacy wrappers have a pending entry"]:::new
  D --> E["Resolve destination and check freshness"]:::system
  E --> F{"Resolver result"}:::policy
  F --> G["Temporary failure • retry through SQS"]:::policy
  F --> H["Final failure • exhaust matching bookmark"]:::new
  H --> I[("Original link stays available")]:::new
  F --> J["Verified • reconcile memberships"]:::new
  J --> K["Ignore deleted or superseded attempts"]:::policy
  J --> L[("Canonical membership and owner redirects")]:::new
  L --> M["Usual article retrieval"]:::system
  L --> N(["Staged capture bound to article"]):::new
  C -.-> O[("Shared failures DLQ")]:::dlq
  O --> P{"Check owner and attempt"}:::new
  P --> Q["Retain matching link as exhausted"]:::new
  P --> R["Ignore an obsolete committed attempt"]:::policy
  P --> T["Legacy submission without a saved bookmark"]:::system
  T --> U(["LinkQueueFailedEvent"]):::event
  U --> V["Inbox failure projection"]:::system
  classDef command fill:#a6d8ff,stroke:#1e6fb8
  classDef system fill:#fff2a8,stroke:#a08a00
  classDef event fill:#ffb976,stroke:#a85800
  classDef policy fill:#d6b8ff,stroke:#6b3fb0
  classDef store fill:#b8e8c5,stroke:#2f7a45
  classDef queue fill:#e8e8e8,stroke:#666
  classDef dlq fill:#f8c8c8,stroke:#a83434
  classDef new fill:#ffd24c,stroke:#a0660b,stroke-width:3px
```

</details>

[Queue wiring](../../projects/save-link/src/infra/index.ts) gives submit-link a batch size of one, 480 seconds of visibility and three receives. Events for resolution on view and claimed email previews share that queue and are routed separately. Invalid account standing retries until the last receive, then stops. Resolution failures before the final receive retry. On the final receive an unresolved wrapper keeps its link with status `exhausted`. An unexpected failure that reaches the [shared dead-letter consumer](../../projects/save-link/src/runtime/domain/submit-link/submit-link-dlq-handler.ts) can settle the matching bookmark by attempt, including its current readlists. The consumer ignores an old committed attempt. It can still report a failed uncommitted legacy submission to Inbox.

On success the transaction reconciles existing memberships, preserves newer decisions and redirects the private handle to the canonical entry. A manual save follows normal re-save rules, including marking a previously read article unread when no later action supersedes the save. Automatic saves respect protected provenance. Deletion markers and attempt checks prevent stale work from recreating a deleted entry or taking over a newer attempt. The pending submission is removed. The verified destination is usable even if body extraction later fails.

The [listing and permalink reads](../../src/packages/article-store/src/dynamodb-saved-article-store.ts) check the owner's partition. The listing uses a strongly consistent partition read for five minutes after a bookmark save or resolution and for 15 seconds after a normal save. This costs more on large queues while the secondary indexes catch up. [Lookup by submitted URL](../../projects/hutch/src/runtime/web/pages/readlist/articles-saved-at.ts) checks the reader’s private handle before consulting shared aliases. Private rows hydrate from their own data. The [reader](../../projects/hutch/src/runtime/web/pages/readlist/reader-page.page.ts) and [Siren card](../../projects/hutch/src/runtime/web/api/article-siren.ts) can show the original link without shared content. Pending panels poll within a bounded budget. Exhaustion stops polling. A new content version invalidates the old response when a destination or terminal state arrives.

## 3. Bind a staged capture

![Capture binding and recovery](diagrams/captures.svg)

[BPMN image](diagrams-bpmn/captures.png) · [Editable BPMN](diagrams-bpmn/captures.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TD
  A["Extension save with browser capture"]:::command --> B[("Private pending HTML or PDF in S3")]:::store
  A --> C{"Verified destination available?"}:::policy
  C -->|Yes| D["SaveLinkRawHtmlCommand or SaveLinkRawPdfCommand"]:::command
  C -->|Later| E["SubmitLink handler binds capture to canonical URL"]:::new
  E --> F(["BookmarkHtmlCaptureBoundEvent"]):::new
  E --> G(["BookmarkPdfCaptureBoundEvent"]):::new
  D -->|HTML| H[("save-link-raw-html-command-q")]:::queue
  D -->|PDF| I[("save-link-raw-pdf-command-q")]:::queue
  F --> H
  G --> I
  H --> J["Verify source, read staged HTML by attempt and pending URL"]:::new
  I --> K["Verify source, read staged PDF by attempt and pending URL"]:::new
  B -.-> J
  B -.-> K
  J --> L["Parse page and record tier 0"]:::system
  K --> M["PDF parsing, OCR and allowance checks"]:::system
  M -->|Usable| L
  M -->|Held or unsupported| N[("Persist reader outcome")]:::store
  L --> O(["TierContentExtractedEvent"]):::event
  L -.->|Unhandled error| P[("Shared failures DLQ")]:::dlq
  M -.->|Unhandled error| P
  P --> Q["Settle the failed crawl attempt"]:::system
  classDef command fill:#a6d8ff,stroke:#1e6fb8
  classDef system fill:#fff2a8,stroke:#a08a00
  classDef event fill:#ffb976,stroke:#a85800
  classDef policy fill:#d6b8ff,stroke:#6b3fb0
  classDef store fill:#b8e8c5,stroke:#2f7a45
  classDef queue fill:#e8e8e8,stroke:#666
  classDef dlq fill:#f8c8c8,stroke:#a83434
  classDef new fill:#ffd24c,stroke:#a0660b,stroke-width:3px
```

</details>

The browser may have supplied the page before the destination was known. The submission carries the capture media type, optional title and capture trigger. The bytes stay in private storage. A verified destination allows submit-link to emit a binding fact. Each fact uses the same detail schema as the existing raw command for its media type. [HTML](../../projects/save-link/src/runtime/domain/save-link-raw-html/save-link-raw-html-command-handler.ts) and [PDF](../../projects/save-link/src/runtime/domain/save-link-raw-pdf/save-link-raw-pdf-command-handler.ts) workers verify the source before reading bytes under the save attempt and `pendingUrl`. Existing captures fall back to the destination key. The canonical URL identifies the resulting tier candidate.

EventBridge rules match source and detail type. The queue policies authorize the respective rule ARNs. Both raw queues use one record per invocation and the shared failures queue. HTML visibility is 480 seconds. PDF visibility is 1,800 seconds, with a single receive to avoid repeating expensive OCR automatically. The dead-letter router dispatches by source queue. Capture failures affect the crawl outcome while the owner entry survives.

## 4. Retrieve content through the ordinary pipeline

![Standard article retrieval](diagrams/article.svg)

[BPMN image](diagrams-bpmn/article.png) · [Editable BPMN](diagrams-bpmn/article.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TD
  A["SaveLinkCommand or anonymous crawl"]:::command --> B["Simple crawl or verified archive lookup"]:::system
  C["Accepted SubmitLink work"]:::new --> B
  B -->|Terminal response| D[("Crawl status and reason")]:::store
  B -->|Needs another fetcher| E(["SimpleCrawlUnsupportedEvent"]):::event
  E --> F["Choose render or comprehensive crawl"]:::policy
  F --> G["RenderCrawlCommand"]:::command
  F --> H["ComprehensiveCrawlCommand"]:::command
  G --> I["Render page or parse document"]:::system
  H --> I
  I --> J(["TierContentExtractedEvent"]):::event
  B -->|Candidate| J
  K["Verified extension content"]:::system --> J
  J --> L["Select the most complete candidate"]:::system
  L --> M[("Article metadata, content and version")]:::store
  L --> N(["CanonicalContentChangedEvent"]):::event
  N --> O["Refresh related content and highlight anchors"]:::system
  L --> P["GenerateSummaryCommand"]:::command
  P --> Q["Generate or skip summary"]:::system
  Q --> R[("Summary and excerpt")]:::store
  Q --> S(["SummaryGenerated or SummaryGenerationFailed"]):::event
  M --> T["Refresh queue and reader"]:::system
  R --> T
  D --> T
  classDef command fill:#a6d8ff,stroke:#1e6fb8
  classDef system fill:#fff2a8,stroke:#a08a00
  classDef event fill:#ffb976,stroke:#a85800
  classDef policy fill:#d6b8ff,stroke:#6b3fb0
  classDef store fill:#b8e8c5,stroke:#2f7a45
  classDef queue fill:#e8e8e8,stroke:#666
  classDef dlq fill:#f8c8c8,stroke:#a83434
  classDef new fill:#ffd24c,stroke:#a0660b,stroke-width:3px
```

</details>

A known, current article can skip retrieval. A stale article can trigger a conditional freshness check. A newly accepted eligible article starts crawl and summary tracking. A non-article host keeps a link without a crawl. Automatic submissions can defer metered work until reader engagement. For submissions the first crawl runs inside the worker after reconciliation. A verified archive can contribute another candidate. A classified failure or the last unsuccessful receive records the crawl outcome. Deferred jobs, terminal responses and successful candidates each leave the bookmark accessible.

The unsupported-crawl policy routes JavaScript requirements, blocks and HTTP/2 stream resets to rendering. Other deferred work uses the comprehensive crawler. [Selection](../../projects/save-link/src/runtime/domain/select-content/select-content-work.ts) can retain an existing winner or promote a better candidate. The published change feeds the highlight and related-article consumers. Summary work runs through its own queue, with terminal skipped, ready or failed states. Each ready field becomes available through the ordinary reader and list responses.

## Command → System → Event(s) reference

| Command or fact | Handler and outcome | Next work |
|---|---|---|
| Authenticated save, bulk item or import selection | The producer writes the owner entry and emits `LinkQueuedEvent`. An automatic email output can also emit `EmailOutputSavedToAllEvent`. | Inbox records the saved link and tracks delivery of selected outputs. A new private submission triggers the stream consumer. |
| DynamoDB INSERT | Smart readlist intake validates the owner and attempt or checks applicable smart definitions. | `SubmitLinkCommand` for durable submissions. `MatchSmartReadlistsCommand` for eligible ordinary saves. |
| `MatchSmartReadlistsCommand` | The matching worker evaluates definitions and emits `SmartReadlistsMatchedEvent`. | Accepted smart filings are completed before the event. The separate `FileArticleIntoReadlistCommand` path also checks removals and readlist existence. |
| `SubmitLinkCommand` | The worker resolves identity, merges or exhausts, handles legacy saves and emits applicable queue, email, capture and crawl facts. | Existing saves can finish immediately. New eligible entries emit `QueueEntryCreatedEvent` for related articles. Legacy refusals can emit `LinkQueueFailedEvent` for Inbox. |
| `BookmarkHtmlCaptureBoundEvent`, `BookmarkPdfCaptureBoundEvent`, `SaveLinkRawHtmlCommand`, `SaveLinkRawPdfCommand` | The matching raw worker verifies the binding and processes the staged capture. | `TierContentExtractedEvent` or a terminal capture outcome. |
| `SaveLinkCommand`, `SaveAnonymousLinkCommand` and in-process submission crawl | The crawler records a candidate, terminal outcome or `SimpleCrawlUnsupportedEvent`. | Tier selection or the unsupported-crawl policy. |
| `SimpleCrawlUnsupportedEvent` | The policy chooses a suitable fetcher. | `RenderCrawlCommand` or `ComprehensiveCrawlCommand`. |
| `RenderCrawlCommand`, `ComprehensiveCrawlCommand` | Browser rendering or document processing emits candidates or records the final status. | `TierContentExtractedEvent` or terminal fallback. |
| `TierContentExtractedEvent` | The selector compares candidates, persists canonical content and can emit `CanonicalContentChangedEvent`. | Re-anchor highlights, refresh related content and run eligible summary work. |
| `GenerateSummaryCommand` | The summary worker persists the result. | `SummaryGeneratedEvent` or `SummaryGenerationFailedEvent` reaches its logging consumer. The reader displays available content independently. |
| `StaleCheckRequestedEvent`, `UpdateFetchTimestampCommand` | The freshness worker checks current content or updates its timestamp. | A change can request `RefreshArticleContentCommand`, followed by `RefreshContentExtractedEvent` and content selection. |
| `ResolveArticleOnViewCommand`, `EmailLinkPreviewAttemptClaimedEvent` | The shared submit-link router dispatches normal article resolution and email preview work separately from private submissions. | Their own terminal handlers settle pending article or preview state. |

## Review checks

The [owner route regression](../../projects/hutch/src/runtime/web/pages/readlist/readlist.bookmark.route.test.ts) covers a fresh session, original link, private panels, Siren refresh, exhausted state and a later canonical destination. The [worker regressions](../../projects/save-link/src/runtime/domain/submit-link/submit-link-command-handler.test.ts) cover redelivery and terminal outcomes. These describe local behavior. No production deployment or historical recovery is part of this snapshot.
