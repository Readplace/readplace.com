# Each article's words are kept on its row

Captured from the **uncommitted working tree** over base commit `657f5ea` (`main`), whose 2026-12-27 subject is **docs(blog-site): correct what deleting an account removes (#1733)**. Generated 2026-12-27.

A new hutch Lambda, `index-article-words`, subscribes to `CanonicalContentChanged` and stores the distinct words of the article's text on the article's own row. A search already reads those rows, so it can later match words in the text without opening a stored body. In this snapshot nothing reads the words yet.

- **New subscriber.** The event already fed three queues: the summary, related articles and highlights. It now also feeds the `index-article-words` queue, which has its own dead-letter queue with an email alarm. The publishers and the other subscribers are unchanged.
- **Nothing waits for it.** A save, a refresh and a recrawl end before the event is delivered. When this worker is stopped or fails, only the stored words are missing.
- **Read, then write on the same version.** The Lambda reads the content hash, the selection revision, the owner and the stored words of the row, then the body from the content bucket as that owner. The write carries the condition that the selection revision is still the one it read. A failed condition fails the message, and the next delivery reads the row afresh.
- **Nothing to do.** Words already stored for the current content hash end the message. So do a row that is gone, a withheld or missing body and a mailbox page, each with no write.
- **Size.** The words are folded, listed once and compressed. Up to 102,400 bytes are stored with the content hash. A longer list stores the hash alone, so the row shows that this text was looked at.
- **A removal clears them.** After the last delete and before the next event, the removal worker removes both columns and adds one to the selection revision. A words worker that read the row before then can no longer write. A purge removes both columns with everything else derived from the content.
- **Reporting.** Each message that ends logs one line with the address and its outcome, never a word of the text.

The previous record of this event's subscribers is [the 2026-11-07 snapshot](../2026-11-07-f173b0b0a/reanchor-highlights.md). The recompute of a skipped Next read, drawn here without highlight, was added between the two.

---

## Legend

Gold with a thick border marks what this change adds. Everything else is existing behaviour shown for context.

![Legend](diagrams/legend.svg)

[BPMN image](diagrams-bpmn/legend.png) · [Editable BPMN](diagrams-bpmn/legend.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart LR
    classDef command fill:#a6d8ff,stroke:#1e6fb8,color:#000
    classDef system  fill:#fff2a8,stroke:#a08a00,color:#000
    classDef event   fill:#ffb976,stroke:#a85800,color:#000
    classDef store   fill:#b8e8c5,stroke:#2f7a45,color:#000
    classDef queue   fill:#e8e8e8,stroke:#666,color:#000
    classDef dlq     fill:#f8c8c8,stroke:#a83434,color:#000
    classDef new     fill:#ffd24c,stroke:#a0660b,stroke-width:3px,color:#000

    C["Command"]:::command
    S["System / aggregate"]:::system
    E(("Event")):::event
    R[("Read model / store")]:::store
    Q[("Queue")]:::queue
    D[("DLQ")]:::dlq
    N["Added by this change"]:::new
    C --> S --> E
    S --> R
    E --> Q
    Q -. "after the last receive" .-> D
    S -- "new edge" --> N
    linkStyle 5 stroke:#a0660b,stroke-width:3px
```

</details>

---

## End-to-end flow

![End-to-end flow](diagrams/end-to-end-flow.svg)

[BPMN image](diagrams-bpmn/end-to-end-flow.png) · [Editable BPMN](diagrams-bpmn/end-to-end-flow.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart LR
    classDef command fill:#a6d8ff,stroke:#1e6fb8,color:#000
    classDef system  fill:#fff2a8,stroke:#a08a00,color:#000
    classDef event   fill:#ffb976,stroke:#a85800,color:#000
    classDef store   fill:#b8e8c5,stroke:#2f7a45,color:#000
    classDef queue   fill:#e8e8e8,stroke:#666,color:#000
    classDef dlq     fill:#f8c8c8,stroke:#a83434,color:#000
    classDef new     fill:#ffd24c,stroke:#a0660b,stroke-width:3px,color:#000

    SAVE["Select content after a save: new body, new source or revoked copy"]:::system
    RECRAWL["Select content after a recrawl: a copy other than the one shown"]:::system
    REFRESH["Select content after a refresh: new body or revoked copy"]:::system
    CCC(("CanonicalContentChanged")):::event
    SAVE --> CCC
    RECRAWL --> CCC
    REFRESH --> CCC

    CCC --> SQ[("canonical-content-changed queue")]:::queue
    SQ --> SL["Ask for a new summary"]:::system
    SL --> GS["GenerateSummary"]:::command

    CCC --> CQ[("compute-related-articles queue")]:::queue
    CQ --> CL["Recompute a skipped Next read"]:::system

    CCC --> HQ[("reanchor-highlights queue")]:::queue
    HQ --> HL["Re-anchor highlights, prepare a book's sections"]:::system
    HL --> HR(("HighlightsReanchored")):::event

    CCC --> WQ[("index-article-words queue")]:::new
    WQ --> WL["index-article-words Lambda"]:::new
    WQ -. "after the last receive" .-> WD[("index-article-words DLQ, email alarm")]:::new
    WL -- "consistent read: hash, revision, owner, words" --> AT[("Articles table")]:::store
    WL -- "body, read as the owner" --> CB[("Content bucket")]:::store
    WL -- "words and hash, if the revision is still the one read" --> AT
    WL -- "words are of this hash, or there is no body to read" --> SK["No write"]:::new
    WL -- "the revision moved" --> TH["Throw, SQS retry"]:::new

    linkStyle 11 stroke:#a0660b,stroke-width:3px
    linkStyle 12 stroke:#a0660b,stroke-width:3px
    linkStyle 13 stroke:#a0660b,stroke-width:3px
    linkStyle 14 stroke:#a0660b,stroke-width:3px
    linkStyle 15 stroke:#a0660b,stroke-width:3px
    linkStyle 16 stroke:#a0660b,stroke-width:3px
    linkStyle 17 stroke:#a0660b,stroke-width:3px
    linkStyle 18 stroke:#a0660b,stroke-width:3px
```

</details>

---

## Removal of a reader's copy

![Removal of a reader's copy](diagrams/removal.svg)

[BPMN image](diagrams-bpmn/removal.png) · [Editable BPMN](diagrams-bpmn/removal.bpmn)

<details><summary>Mermaid source</summary>

```mermaid
flowchart LR
    classDef command fill:#a6d8ff,stroke:#1e6fb8,color:#000
    classDef system  fill:#fff2a8,stroke:#a08a00,color:#000
    classDef event   fill:#ffb976,stroke:#a85800,color:#000
    classDef store   fill:#b8e8c5,stroke:#2f7a45,color:#000
    classDef queue   fill:#e8e8e8,stroke:#666,color:#000
    classDef new     fill:#ffd24c,stroke:#a0660b,stroke-width:3px,color:#000

    RC["RemoveMyContent"]:::command
    RC --> RQ[("remove-my-content-command queue")]:::queue
    RQ --> REVOKE["Revoke the reader's copies, delete their objects"]:::system
    REVOKE --> SHOWN{"Was the copy that is shown removed?"}
    SHOWN -- "no" --> KEEP["Keep the row and its words"]:::system
    SHOWN -- "yes" --> WAIT["Put the row back to waiting, delete the shown copy"]:::system
    WAIT --> CLEAR["Remove the words and their hash, add one to the revision"]:::new
    CLEAR --> AT[("Articles table")]:::store
    CLEAR --> LEFT{"What is left?"}
    LEFT -- "another stored copy" --> RS(("ReselectAfterRemoval")):::event
    LEFT -- "savers only" --> RI(("RecrawlLinkInitiated")):::event
    LEFT -- "nothing and nobody" --> PURGE["Delete every object, strip the row, the words included"]:::system
    PURGE --> AT
    RS --> SEL["Select content"]:::system
    RI --> SEL
    SEL --> CCC(("CanonicalContentChanged")):::event

    linkStyle 5 stroke:#a0660b,stroke-width:3px
    linkStyle 6 stroke:#a0660b,stroke-width:3px
    linkStyle 7 stroke:#a0660b,stroke-width:3px
```

</details>

---

## Command → System → Event(s) reference

| Command or event | Detail | System | Emits | Triggers next |
|---|---|---|---|---|
| Selection after a save | the body or its source is new, or the shown copy was revoked | select-content | `CanonicalContentChanged` | summary, skipped Next read, highlights, words |
| Selection after a recrawl | it picks a copy other than the one shown, even with the same text | recrawl selection | `CanonicalContentChanged`, `RecrawlCompleted` | summary, skipped Next read, highlights, words |
| Selection after a recrawl | it keeps the copy shown | recrawl selection | `RecrawlCompleted` | — |
| Selection after a refresh | the body is new, or the shown copy was revoked | select-content, refresh mode | `CanonicalContentChanged` | summary, skipped Next read, highlights, words |
| `CanonicalContentChanged` | `{url}` | canonical-content-changed | none | `GenerateSummary`, unless the summary is settled for this body |
| `CanonicalContentChanged` | `{url}` | compute-related-articles | none | recompute of a skipped Next read |
| `CanonicalContentChanged` | `{url}` | reanchor-highlights | `HighlightsReanchored` | — |
| `CanonicalContentChanged` | `{url}`; new subscriber | index-article-words | none; one log line with the address and `written` or `over the limit` | — |
| index-article-words, nothing to do | the words are of this hash (`unchanged`), or there is no row or no body to read (`no body`) | index-article-words | none; one log line | — |
| index-article-words, race | the selection revision moved after the read | index-article-words | none; throws | SQS retry, then the DLQ and its email alarm |
| `RemoveMyContent` | the shown copy was removed; new step | remove-my-content | words and hash removed, revision + 1, then `ReselectAfterRemoval` or `RecrawlLinkInitiated` | a new selection, then `CanonicalContentChanged` |
| `RemoveMyContent` | nothing and nobody is left | remove-my-content | none; the row is stripped, the words included | — |
