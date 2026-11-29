# The comprehensive crawl reuses the PDF the render tier fetched

Snapshot of the uncommitted working tree over `e5c4f3d55` (`main`), whose 2026-11-29 subject is **fix(@packages/crawl-article): retry the unlocker through a challenged origin**. Generated 2026-11-29. Captured from a dirty working tree — the whole change is uncommitted on top of the base commit.

A save the free crawl cannot read goes to the render crawl. When the render crawl's paid web-unlocker fetch answers with a PDF, the render Lambda cannot extract it (it has no PDF extractor), so it hands the save on to the comprehensive crawl. Until this change the comprehensive crawl then fetched the same URL again from the origin, and a second fetch of a challenged origin can fail where the first succeeded.

- **The render tier keeps the bytes.** When the web-unlocker leg receives a 2xx PDF, the crawl returns `unsupported` with the PDF attached. The render handler stages the bytes in the content bucket under the existing PDF staging prefix (one `PutObject`, the same staging helper the PDF extractor uses) and adds an optional `stagedPdf` reference — key, HTTP status, final URL, `etag`, `last-modified` — to the `ComprehensiveCrawlCommand` it already publishes.
- **The comprehensive tier reads them back.** After claiming its metered leg and its paid-crawl budget slot, the comprehensive handler downloads the staged object and passes it to the crawl as `prefetchedPdf`. The crawl builds the fetched response from it in place of its one conditional GET, so it makes no network fetch for the article URL. The body-hash gate, media classification, the awaiting-saver gate, PDF extraction and OCR, and the final-URL and status stamping all run as for a live fetch.
- **Nothing else moves.** A non-2xx PDF-typed body, a non-PDF unsupported body, and every command from the simple-crawl-unsupported policy carry no `stagedPdf` and behave as before. The staged object is not deleted by either Lambda; the existing 1-day lifecycle rule on the staging prefix expires it.

No queue, subscription, Lambda resource, IAM statement, bucket, lifecycle rule, DLQ route or environment value changes: both Lambdas already hold read and write policies on the content bucket and its name. The field is optional on the wire schema, so a message queued before the deploy still parses and takes today's path.

---

## Legend

Amber (`classDef new`) marks what this change adds or changes. Everything else is existing infrastructure shown for context.

![Legend](diagrams/legend.svg)

[BPMN image](diagrams-bpmn/legend.png) · [Editable BPMN](diagrams-bpmn/legend.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart LR
    classDef command fill:#a6d8ff,stroke:#1e6fb8,color:#000
    classDef system  fill:#fff2a8,stroke:#a08a00,color:#000
    classDef event   fill:#ffb976,stroke:#a85800,color:#000
    classDef policy  fill:#d6b8ff,stroke:#6b3fb0,color:#000
    classDef store   fill:#b8e8c5,stroke:#2f7a45,color:#000
    classDef queue   fill:#e8e8e8,stroke:#666,color:#000
    classDef dlq     fill:#f8c8c8,stroke:#a83434,color:#000
    classDef new     fill:#ffd24c,stroke:#a0660b,stroke-width:3px,color:#000

    C["Command"]:::command
    S["System / aggregate"]:::system
    E(("Event")):::event
    P["Policy / reaction"]:::policy
    R[("Read model / store")]:::store
    Q[("Queue")]:::queue
    D[("DLQ")]:::dlq
    N["Added or changed by this change"]:::new
```

</details>

---

## 1. The render crawl defers a PDF and stages its bytes

The free crawl's `SimpleCrawlUnsupported` reaches the policy, which sends a blocked or JavaScript-required save to the render crawl and a non-HTML or paywalled one straight to the comprehensive crawl (with no `stagedPdf`). The render crawl climbs its ladder: direct render, then the paid web-unlocker fetch, then the paid residential render. When the web-unlocker fetch's body is unsupported and the reason is not terminal, the handler defers to the comprehensive crawl. For a 2xx PDF it first stages the bytes and puts the reference on the command. A JavaScript-required body goes on down the ladder; a terminal reason marks the crawl unsupported, or hands the archive candidates to selection.

![The render crawl defers a PDF and stages its bytes](diagrams/render-pdf-deferral.svg)

[BPMN image](diagrams-bpmn/render-pdf-deferral.png) · [Editable BPMN](diagrams-bpmn/render-pdf-deferral.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TD
    classDef command fill:#a6d8ff,stroke:#1e6fb8,color:#000
    classDef system  fill:#fff2a8,stroke:#a08a00,color:#000
    classDef event   fill:#ffb976,stroke:#a85800,color:#000
    classDef policy  fill:#d6b8ff,stroke:#6b3fb0,color:#000
    classDef store   fill:#b8e8c5,stroke:#2f7a45,color:#000
    classDef queue   fill:#e8e8e8,stroke:#666,color:#000
    classDef dlq     fill:#f8c8c8,stroke:#a83434,color:#000
    classDef new     fill:#ffd24c,stroke:#a0660b,stroke-width:3px,color:#000

    SCU(("SimpleCrawlUnsupported")):::event
    PQ[("simple-crawl-unsupported-policy queue")]:::queue
    POL["Simple-crawl-unsupported policy"]:::policy
    RCC["RenderCrawlCommand"]:::command
    RQ[("render-crawl-command queue")]:::queue
    RH["Render crawl handler: prepare identity, pick start page"]:::system
    DR["Direct render (free)"]:::system
    WU["Web-unlocker fetch (paid metered leg), body retained"]:::system
    RR["Residential render (paid, render budget)"]:::system
    CA["crawlArticle with no PDF extractor: unsupported + deferredPdf when the PDF answered 2xx"]:::new
    DEC{"Unsupported reason"}:::system
    STAGE["Stage the PDF bytes: one PutObject"]:::new
    BUCKET[("Content bucket: pdf-rasterise-staging/uuid/source.pdf, expires after 1 day")]:::store
    STAGEMARK["Mark crawl stage comprehensive-fetching"]:::system
    ART[("Articles table")]:::store
    CCCN["ComprehensiveCrawlCommand + optional stagedPdf: key, httpStatus, finalUrl, etag, lastModified"]:::new
    CCC["ComprehensiveCrawlCommand, no stagedPdf"]:::command
    UNS["Mark crawl unsupported, or hand archive candidates to selection"]:::system
    TCE(("TierContentExtracted / Recrawl / Refresh ContentExtracted")):::event
    DLQ[("save-link failures DLQ")]:::dlq

    SCU --> PQ --> POL
    PQ -. "exhausted receives" .-> DLQ
    POL -- "blocked / javascript-required" --> RCC
    POL -- "non-html / paywall / none" --> CCC
    RCC --> RQ --> RH
    RQ -. "failed receive" .-> DLQ
    RH --> DR
    DR -- "blocked or unreadable" --> WU
    WU --> CA
    CA -- "readable 2xx body" --> TCE
    CA -- "unsupported" --> DEC
    DEC -- "javascript-required" --> RR
    DEC -- "terminal reason" --> UNS --> ART
    DEC -- "not terminal, 2xx PDF held" --> STAGE --> BUCKET
    STAGE --> STAGEMARK
    DEC -- "not terminal, no PDF held" --> STAGEMARK
    STAGEMARK --> ART
    STAGEMARK -- "with the staged reference" --> CCCN
    STAGEMARK -- "without one" --> CCC
    DR --> TCE
    RR --> TCE
```

</details>

---

## 2. The comprehensive crawl reads the staged PDF instead of fetching

The comprehensive-crawl queue delivers once (its DLQ takes the first failure). The handler resolves the article's identity, claims the `comprehensive` metered leg (a leg settled or in flight under another message is replayed or skipped; with no permit it waits for a reader), captures an archive candidate when the article has a content source, and consumes a paid-crawl budget slot. Only then, if the command carries `stagedPdf`, it downloads that object; a failed download fails the record. The crawl takes the downloaded bytes as its fetched response and skips the network; without `stagedPdf` it makes the conditional GET as before. From there the PDF path is shared: the hash gate, the awaiting-saver and OCR-quota gates, staging for the per-page OCR fan-out, LLM cleanup, diff review, parse, finalize and commit.

![The comprehensive crawl reads the staged PDF](diagrams/comprehensive-prefetched-pdf.svg)

[BPMN image](diagrams-bpmn/comprehensive-prefetched-pdf.png) · [Editable BPMN](diagrams-bpmn/comprehensive-prefetched-pdf.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart TD
    classDef command fill:#a6d8ff,stroke:#1e6fb8,color:#000
    classDef system  fill:#fff2a8,stroke:#a08a00,color:#000
    classDef event   fill:#ffb976,stroke:#a85800,color:#000
    classDef policy  fill:#d6b8ff,stroke:#6b3fb0,color:#000
    classDef store   fill:#b8e8c5,stroke:#2f7a45,color:#000
    classDef queue   fill:#e8e8e8,stroke:#666,color:#000
    classDef dlq     fill:#f8c8c8,stroke:#a83434,color:#000
    classDef new     fill:#ffd24c,stroke:#a0660b,stroke-width:3px,color:#000

    CCC["ComprehensiveCrawlCommand + optional stagedPdf"]:::new
    CQ[("comprehensive-crawl-command queue, 1800 s visibility")]:::queue
    DLQ[("save-link failures DLQ, after 1 receive")]:::dlq
    CH["Comprehensive crawl handler: resolve identity"]:::system
    LEG["Claim comprehensive metered leg"]:::system
    LEDGER[("Metered leg ledger")]:::store
    AWAIT["Mark awaiting reader, or hand candidates to selection"]:::system
    ARCH["Archive capture candidate, when a content source exists"]:::system
    BUD["Consume paid-crawl budget slot"]:::system
    BUDT[("Paid crawl budget table")]:::store
    HAS{"stagedPdf on the command?"}:::system
    DL["Download the staged object: GetObject"]:::new
    BUCKET[("Content bucket: pdf-rasterise-staging")]:::store
    PRE["crawlArticle with prefetchedPdf: synthetic 2xx application/pdf response at finalUrl, no network fetch"]:::new
    GET["crawlArticle: conditional GET of the article URL"]:::system
    GATE["Hash gate, media classification, awaiting-saver and OCR quota gates"]:::system
    OCR["PDF extract: stage, per-page OCR fan-out, LLM cleanup, diff review"]:::system
    LAMBDAS["pdf-page-ocr, page-llm-cleanup, document-diff-review Lambdas"]:::system
    FIN["Finalize and commit deferred crawl"]:::system
    ART[("Articles table + tier sources")]:::store
    TCE(("TierContentExtracted / RecrawlContentExtracted / RefreshContentExtracted")):::event
    FAIL["Mark unsupported, not found or exhausted; refund the budget slot"]:::system
    HELD["over-ocr-quota / pdf-awaiting-saver: mark awaiting reader"]:::system
    CMP(("Archive comparison to selection, when candidates exist")):::event

    CCC --> CQ --> CH
    CQ -. "failed receive" .-> DLQ
    CH --> LEG --> LEDGER
    LEG -- "no permit" --> AWAIT
    LEG -- "permit" --> ARCH --> BUD --> BUDT
    BUD -- "denied" --> FAIL
    BUD -- "allowed" --> HAS
    HAS -- "yes" --> DL --> BUCKET
    DL -- "bytes" --> PRE
    DL -. "download fails: record fails" .-> DLQ
    HAS -- "no" --> GET
    PRE --> GATE
    GET --> GATE
    GATE --> OCR --> LAMBDAS
    OCR --> FIN --> ART
    FIN --> TCE
    GATE -- "unchanged hash, unsupported, not found, blocked" --> FAIL --> ART
    GATE --> HELD --> ART
    FIN --> CMP
```

</details>

---

## Command → System → Event(s) reference

| Command / trigger | System | Event(s) emitted | Next command(s) |
|---|---|---|---|
| SimpleCrawlUnsupported (blocked, javascript-required) | Simple-crawl-unsupported policy | — | RenderCrawlCommand |
| SimpleCrawlUnsupported (non-html, paywall, none) | Simple-crawl-unsupported policy | — | ComprehensiveCrawlCommand without `stagedPdf` |
| RenderCrawlCommand, readable body on any leg | Render crawl | TierContentExtracted, RecrawlContentExtracted or RefreshContentExtracted | — |
| RenderCrawlCommand, web-unlocker body unsupported, not terminal, 2xx PDF held | Render crawl: stages the bytes in the content bucket, marks `comprehensive-fetching` | — | **ComprehensiveCrawlCommand with `stagedPdf`** (new) |
| RenderCrawlCommand, web-unlocker body unsupported, not terminal, no PDF held | Render crawl: marks `comprehensive-fetching` | — | ComprehensiveCrawlCommand without `stagedPdf` |
| RenderCrawlCommand, web-unlocker body javascript-required | Render crawl | — | Residential render leg, same Lambda |
| RenderCrawlCommand, terminal unsupported reason | Render crawl: marks unsupported, or hands candidates to selection | Archive comparison when candidates exist | — |
| ComprehensiveCrawlCommand with `stagedPdf` | Comprehensive crawl: **downloads the staged PDF and crawls it with no fetch** (new), then the shared PDF path | TierContentExtracted, RecrawlContentExtracted or RefreshContentExtracted; archive comparison when candidates exist | — |
| ComprehensiveCrawlCommand without `stagedPdf` | Comprehensive crawl: conditional GET, then the shared PDF path | As above | — |
| ComprehensiveCrawlCommand, no leg permit | Comprehensive crawl | Archive comparison when candidates exist, else marks awaiting reader | — |
| ComprehensiveCrawlCommand, staged object missing or unreadable | Comprehensive crawl: record fails | — | save-link failures DLQ (1 receive) |
| Render, policy or comprehensive queue exhausted | Save-link failures DLQ consumer | Failure facts as before (the dead-letter schema parses `stagedPdf` with the command) | — |
