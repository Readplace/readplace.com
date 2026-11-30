# Newsletter Issue Link Recrawl: import previews and on-view retries

Captured at commit `6ae4903` on branch `rp/charming-mendel-tci564`, from the uncommitted working tree over that commit. A newsletter issue's links still get one preview each when the email is imported. A paid reader who views the issue on a readlist page, a Siren listing or the reader now starts a sweep that retries those previews through the same tier-1, render and comprehensive fetches an article save uses. Nothing a retry fetches is stored as an article.

## Legend

Blue is a command, yellow is a system, orange is an event, purple is a policy, green is a store, gray is a queue, and pink is a dead-letter queue. Gold, with a thick border, marks a node this snapshot adds or changes; an edge into or out of a gold node is new too.

Subscriptions: the inbox Pulumi program subscribes its new sweep Lambda to `RecrawlEmailIssueLinksCommand`. The save-link Pulumi program gives each new event its own rule targeting an existing queue: `EmailLinkPreviewAttemptClaimed` the submit-link queue (beside `SubmitLinkCommand` and `ResolveArticleOnViewCommand`), `EmailLinkPreviewDeferredToRender` the render-crawl queue, and `EmailLinkPreviewDeferredToComprehensive` the comprehensive-crawl queue; each Lambda's composition root and its dead-letter handler route the event by detail type. Nothing subscribes to `EmailIssueLinksSwept` or `EmailLinkPreviewAttemptSettled`. The hutch side runs only when `ISSUE_LINK_RECRAWL_ON_VIEW_ENABLED` is `true`; otherwise its admission is a no-op.

## Import preview, now fenced by a demand attempt

![Import preview](diagrams/import-preview.svg)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TD
    classDef cmd fill:#a6d8ff,stroke:#1e6fb8
    classDef sys fill:#fff2a8,stroke:#a08a00
    classDef evt fill:#ffb976,stroke:#a85800
    classDef policy fill:#d6b8ff,stroke:#6b3fb0
    classDef store fill:#b8e8c5,stroke:#2f7a45
    classDef queue fill:#e8e8e8,stroke:#666
    classDef dlq fill:#f8c8c8,stroke:#a83434
    classDef new fill:#ffd24c,stroke:#a0660b,stroke-width:3px
    EXTRACT[Extract-email-links handler writes pending link rows]:::sys --> CMD[CrawlEmailLinkPreview one per link]:::cmd
    CMD --> Q[inbox-crawl-email-link-preview queue, 120 s visibility]:::queue
    Q --> H[Crawl-email-link-preview handler]:::sys
    H --> REDELIVER{Redelivery: row no longer pending or holds a demand attempt?}:::new
    REDELIVER -->|Yes| SKIP[Ack: redelivery skipped]:::sys
    REDELIVER -->|No| CRAWL[Tier-1 fetch, body discarded]:::sys
    CRAWL -->|retryable, under 3 receives| RETRY[Retry later at 60 s then 600 s]:::policy
    RETRY --> Q
    CRAWL -->|fetched| OK[setLinkOutcome crawled with metadata]:::sys
    CRAWL -->|other result| FAIL[setLinkOutcome failed with reason]:::sys
    OK --> FENCE{Row still on the import generation?}:::new
    FAIL --> FENCE
    FENCE -->|Yes| LINKS[Inbox email link rows]:::store
    FENCE -->|No: superseded| ACK[Ack: superseded by a newer attempt]:::new
    Q -->|receives exhausted| DLQ[Inbox shared failures DLQ]:::dlq
    DLQ --> ROUTER[Inbox failures DLQ router]:::sys
    ROUTER --> GIVEUP[failPendingLink, written only on the import generation]:::new
    GIVEUP --> LINKS
```

</details>

## On-view admission and the issue sweep

![On-view admission and sweep](diagrams/on-view-sweep.svg)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TD
    classDef cmd fill:#a6d8ff,stroke:#1e6fb8
    classDef sys fill:#fff2a8,stroke:#a08a00
    classDef evt fill:#ffb976,stroke:#a85800
    classDef policy fill:#d6b8ff,stroke:#6b3fb0
    classDef store fill:#b8e8c5,stroke:#2f7a45
    classDef queue fill:#e8e8e8,stroke:#666
    classDef dlq fill:#f8c8c8,stroke:#a83434
    classDef new fill:#ffd24c,stroke:#a0660b,stroke-width:3px
    VIEW[Readlist HTML page, Siren listing, or owner reader open]:::sys --> ADMIT[Hutch admission: keep the reader's own issue URLs, deduplicated]:::new
    ADMIT --> PAID{Paid features?}:::new
    PAID -->|No| NOOP[Log requested, nothing claimed]:::sys
    PAID -->|Yes| CLAIM[claimLinkSweep: 45 min lease, cooldown cutoff]:::new
    CLAIM --> EMAILS[Inbox email rows: sweep id, lease, cursor, completed at]:::store
    CLAIM -->|claimed| CMD[RecrawlEmailIssueLinksCommand]:::new
    CMD -->|publish failed| REL0[releaseLinkSweep and log]:::new
    CMD --> Q[inbox-recrawl-email-issue-links queue, 60 s visibility]:::new
    Q --> W[Sweep worker]:::new
    W --> STALE{Same sweep id with a lease?}:::new
    STALE -->|No| ACKSTALE[Ack: stale sweep]:::sys
    STALE -->|email missing or removed, or no paid features| RELEASE[releaseLinkSweep]:::new
    STALE -->|Yes| EXTRACTED{Link extraction finished or failed?}:::new
    EXTRACTED -->|No| WAIT[Retry later: 60, 120, 300, 600, 900 s]:::new
    EXTRACTED -->|Yes| PAGE[Scan up to 4 pages of 25 link rows from the cursor]:::new
    PAGE --> LINKS[Inbox email link rows]:::store
    PAGE --> ELIG{Row eligibility}:::new
    ELIG -->|eligible| ATTEMPT[claimLinkPreviewAttempt: next generation, new attempt id, 3 h lease]:::new
    ATTEMPT --> LINKS
    ATTEMPT -->|claimed| CLAIMED[EmailLinkPreviewAttemptClaimed]:::new
    ATTEMPT -->|lost, but row holds this sweep's in-flight attempt| CLAIMED
    ELIG -->|in flight for this sweep| CLAIMED
    ELIG -->|import pending| PENDING[Count import-pending rows]:::new
    ELIG -->|cooling down or not needed| SKIPROW[Skip row]:::sys
    PAGE --> CURSOR[recordLinkSweepCursor renews the lease]:::new
    CURSOR --> EMAILS
    CURSOR -->|superseded| LOST[Ack: lease lost]:::sys
    PAGE -->|more pages| WAIT
    PENDING -->|after the last page| WAIT
    WAIT --> Q
    WAIT -->|6th receive| RELEASE
    PAGE -->|last page, nothing pending| COMPLETE[completeLinkSweep starts the cooldown]:::new
    COMPLETE --> EMAILS
    COMPLETE --> SWEPTC[EmailIssueLinksSwept completed]:::new
    RELEASE --> EMAILS
    RELEASE --> SWEPTR[EmailIssueLinksSwept released]:::new
    Q -->|receives exhausted| DLQ[Inbox shared failures DLQ]:::dlq
    DLQ --> ROUTER[Inbox failures DLQ router]:::sys
    ROUTER --> DLQREL[releaseLinkSweep and log, no event]:::new
    DLQREL --> EMAILS
```

</details>

## One preview attempt: tier 1, render, comprehensive, settle

![Preview attempt](diagrams/preview-attempt.svg)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TD
    classDef cmd fill:#a6d8ff,stroke:#1e6fb8
    classDef sys fill:#fff2a8,stroke:#a08a00
    classDef evt fill:#ffb976,stroke:#a85800
    classDef policy fill:#d6b8ff,stroke:#6b3fb0
    classDef store fill:#b8e8c5,stroke:#2f7a45
    classDef queue fill:#e8e8e8,stroke:#666
    classDef dlq fill:#f8c8c8,stroke:#a83434
    classDef new fill:#ffd24c,stroke:#a0660b,stroke-width:3px
    CLAIMED[EmailLinkPreviewAttemptClaimed]:::new --> SQ[Submit-link queue and Lambda, beside ResolveArticleOnViewCommand]:::queue
    SQ --> T1[Tier-1 preview handler]:::new
    T1 --> LOAD{Row holds this generation and attempt id, in flight?}:::new
    LOAD -->|No| STALE1[Ack: attempt no longer current]:::sys
    LOAD -->|Yes| START[startLinkPreviewAttempt by message id]:::new
    START -->|taken by another message| TAKEN[Ack]:::sys
    START --> RECHECK{Still eligible and paid?}:::new
    RECHECK -->|not needed| SETTLE
    RECHECK -->|not paid: not-entitled| SETTLE
    RECHECK -->|Yes| TARGET[Resolve tracker target as an article save does]:::new
    TARGET -->|wrapper unresolved: tracker-unresolved| SETTLE
    TARGET --> FETCH[Tier-1 fetch, nothing stored]:::new
    FETCH -->|fetched: resolved with metadata| SETTLE
    FETCH -->|not found, prohibited, crawl-failed, unreadable| SETTLE
    FETCH -->|blocked, deferrable transport failure, javascript-required| DRENDER[EmailLinkPreviewDeferredToRender with fetchUrl]:::new
    FETCH -->|other deferred unsupported kind| DCOMP[EmailLinkPreviewDeferredToComprehensive with fetchUrl]:::new
    DRENDER --> RQ[Render-crawl queue and Lambda]:::queue
    RQ --> RENDER[Render preview: render ladder, budgets, metered-leg ledger keyed by attempt id]:::new
    RENDER -->|rendered or unlocker-fetched: resolved| SETTLE
    RENDER -->|budget-exhausted or unreadable| SETTLE
    RENDER -->|ladder escalates| DCOMP
    DCOMP --> CQ[Comprehensive-crawl queue and Lambda]:::queue
    CQ --> COMP[Comprehensive preview: metered leg, paid-crawl budget with refund, permit crawl]:::new
    COMP -->|budget-exhausted, resolved, blocked, not-found, unreadable| SETTLE
    SETTLE[settleLinkPreviewAttempt fenced by generation, attempt id and in flight]:::new
    SETTLE --> LINKS[Inbox email link rows]:::store
    SETTLE -->|written| SETTLED[EmailLinkPreviewAttemptSettled with stage and outcome]:::new
    SETTLE -->|superseded| SUP[Log settle superseded]:::sys
    SQ -->|receives exhausted| SDLQ[Save-link shared failures DLQ]:::dlq
    RQ -->|receives exhausted| SDLQ
    CQ -->|receives exhausted| SDLQ
    SDLQ --> DLQH[Submit-link, render and comprehensive DLQ handlers route by detail type]:::sys
    DLQH --> DEAD[Settle stage dead-letter, outcome retries-exhausted]:::new
    DEAD --> SETTLE
```

</details>

## Command → System → Event(s)

| Command or event | System | Event(s) emitted | Next command(s) |
|---|---|---|---|
| `CrawlEmailLinkPreview` (existing) | Inbox crawl-email-link-preview Lambda: tier-1 preview of one imported link; its outcome writes only while the row is on the import generation, and a later outcome is acked as superseded | None | None. Its dead letters go to the inbox failures DLQ, which fails the pending link on the import generation only |
| `RecrawlEmailIssueLinksCommand` (new, from hutch on a readlist page, Siren listing or reader open, after a paid check and a sweep lease claim) | Inbox sweep Lambda: fences on the sweep id, waits for extraction, pages link rows 25 at a time, claims a preview attempt per eligible row | `EmailLinkPreviewAttemptClaimed` per claimed row; `EmailIssueLinksSwept` (completed or released) at the end | Claimed goes to save-link tier 1. Its dead letters release the sweep lease and publish nothing |
| `EmailIssueLinksSwept` (new) | None subscribes | — | None |
| `EmailLinkPreviewAttemptClaimed` (new) | Save-link submit-link Lambda, tier-1 preview handler | `EmailLinkPreviewAttemptSettled`, `EmailLinkPreviewDeferredToRender` or `EmailLinkPreviewDeferredToComprehensive` | Deferred events go to render or comprehensive. Dead letters settle `retries-exhausted` |
| `EmailLinkPreviewDeferredToRender` (new) | Save-link render-crawl Lambda, render preview handler | `EmailLinkPreviewAttemptSettled` or `EmailLinkPreviewDeferredToComprehensive` | Comprehensive. Dead letters settle `retries-exhausted` |
| `EmailLinkPreviewDeferredToComprehensive` (new) | Save-link comprehensive-crawl Lambda, comprehensive preview handler | `EmailLinkPreviewAttemptSettled` | None. Dead letters settle `retries-exhausted` |
| `EmailLinkPreviewAttemptSettled` (new; stage tier-1, render, comprehensive or dead-letter) | None subscribes; the reader's issue-links panel reads the settled link row | — | None |
