# One weekly book from a command

Captured from the **uncommitted working tree** over base commit `657f5ea`, on branch `rp/charming-noether-zkxi3u`, whose 2026-12-27 subject is **docs(blog-site): correct what deleting an account removes (#1733)**. Generated 2026-12-27.

A reader can have their newest unread saves emailed to their Kindle once a week, as one EPUB. This snapshot records the sender: a new `send-weekly-book` Lambda that consumes `SendWeeklyBookCommand` from its own queue and publishes `WeeklyBookSentEvent`.

| | Before | Now |
|---|---|---|
| Automatic EPUB to the Kindle address | None; the reader pressed Send to Kindle for each article | One weekly book, sent by `send-weekly-book` |
| `SendWeeklyBookCommand`, `WeeklyBookSentEvent` | Did not exist | Declared in the shared catalogue |
| Who sends the command | | Nobody yet. `digest-scan` is drawn as the sender because the next change wires it |

- **Unchanged:** `digest-scan`, `send-user-digest` and the digest's own mark on a save (`emailSentAt`). A save can be in a digest and in a weekly book.
- **One send per due time.** The due time is the claim's condition and part of the provider's idempotency key, so a duplicate or retried command cannot send a second book.
- **No consumer of the event.** It records the fact, as `ReaderReadyEmailSentEvent` does.

---

## Legend

Amber with a thick border (`new`) marks what this change adds: the command, the queue, its DLQ, the Lambda and the event. Everything else is existing behaviour shown for context.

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
    P{{"Policy / reaction"}}:::policy
    R[("Read model / store")]:::store
    Q[("Queue")]:::queue
    D[("DLQ")]:::dlq
    N["New in this snapshot"]:::new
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
    classDef policy  fill:#d6b8ff,stroke:#6b3fb0,color:#000
    classDef store   fill:#b8e8c5,stroke:#2f7a45,color:#000
    classDef queue   fill:#e8e8e8,stroke:#666,color:#000
    classDef dlq     fill:#f8c8c8,stroke:#a83434,color:#000
    classDef new     fill:#ffd24c,stroke:#a0660b,stroke-width:3px,color:#000

    T["EventBridge Scheduler: every 6 hours"]:::system --> DQ[("digest-scan queue")]:::queue
    DQ --> DS["digest-scan Lambda"]:::system
    DS -. "planned sender, not wired yet" .-> C["SendWeeklyBookCommand: userId, dueAt"]:::new
    C --> Q[("send-weekly-book queue")]:::new
    Q -. "3 receives" .-> D[("send-weekly-book DLQ + alarm email")]:::new
    Q --> L["send-weekly-book Lambda, batch size 1"]:::new
    L --> U[("Users table: gates, claim, finish")]:::store
    L --> SP[("Subscription table: paid features")]:::store
    L --> UA[("User-articles table: pick unread saves, mark them in a book")]:::store
    L --> A[("Articles table and content bucket: bodies and images")]:::store
    L --> R["Resend: one email to the Kindle address, EPUB attached, one key per due time"]:::system
    L --> E(("WeeklyBookSentEvent: userId, articleCount, sentAt")):::new
    E --> N["No consumer"]:::system
    L -- "saves that wait for a reader" --> V["ResolveArticleOnViewCommand, surface weekly-book"]:::command
    V --> SL["Save-link on-view resolution"]:::system
```

</details>

The command goes straight to the queue, as `SendUserDigestCommand` does, so no EventBridge rule carries it. The event goes through the shared bus and matches no rule.

A save whose crawl waits for a reader is asked for on the reader's behalf, at most ten per run, and can be in a later book. A timer is not a reader's opening, so this never buys the last residential render.

---

## What the send-weekly-book Lambda decides

![What the send-weekly-book Lambda decides](diagrams/send-weekly-book-handler.svg)

[BPMN image](diagrams-bpmn/send-weekly-book-handler.png) · [Editable BPMN](diagrams-bpmn/send-weekly-book-handler.bpmn)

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

    C["SendWeeklyBookCommand"]:::command --> P0{{"Reader exists and the book is on?"}}:::policy
    P0 -- "no" --> STOP["Stop: nothing changes"]:::system
    P0 -- "yes" --> P1{{"Address, verified email, live account, not age-locked, paid features?"}}:::policy
    P1 -- "no" --> PP["Postpone: due time moves on a week, if it is still this one"]:::system
    P1 -- "yes" --> P2{{"Is this the due time on the row?"}}:::policy
    P2 -- "yes" --> PICK["Pick up to ten newest unread saves in no earlier book"]:::system
    PICK -- "none" --> PP
    PICK -- "some" --> B1["Build the EPUB"]:::system
    B1 --> CL{{"Claim the week: due time, address and gates unchanged?"}}:::policy
    CL -- "lost" --> STOP
    CL -- "claimed" --> SEND["Send with the key for this due time"]:::system
    P2 -- "no" --> P3{{"Claimed by this due time, under 23h55m ago?"}}:::policy
    P3 -- "no" --> STOP
    P3 -- "yes" --> B2["Rebuild the same EPUB from the claimed URLs"]:::system
    B2 -- "every article gone" --> STOP
    B2 --> SEND
    SEND -. "provider error" .-> F["Record fails: SQS retries, then dead-letters"]:::queue
    SEND -- "sent, or the key was already used" --> M["Mark the saves in a book"]:::system
    M --> E(("WeeklyBookSentEvent")):::event
    E --> FIN["Finish: record the send, clear the claim"]:::system
    FIN --> U[("Users table")]:::store
```

</details>

The last receive marks nothing. A redrive within the retry window sends the same book under the same key; a later one does nothing, unless the week was never claimed, in which case it builds the book.

---

## Command → System → Event(s) reference

| Command or event | Detail | System | Emits | Triggers next |
|---|---|---|---|---|
| `SendWeeklyBookCommand` (**new**) | `userId`, `dueAt`; direct SQS | `send-weekly-book` Lambda (**new**) | `WeeklyBookSentEvent` once the email is accepted; nothing when it stops or postpones | `ResolveArticleOnViewCommand` for saves that wait for a reader |
| `WeeklyBookSentEvent` (**new**) | `userId`, `articleCount`, `sentAt`; source `hutch.weekly-book`, detail type `WeeklyBookSent` | none | nothing | nothing |
| `ResolveArticleOnViewCommand` | the claimed article, surface `weekly-book` (**new value**) | Save-link on-view resolution | its existing events | its existing chain |
