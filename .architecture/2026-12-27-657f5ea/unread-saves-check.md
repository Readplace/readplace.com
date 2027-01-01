# A Smart Readlist checks the reader's unread articles

Captured from the **uncommitted working tree** over base commit `657f5ea`, whose 2026-12-27 subject is **docs(blog-site): correct what deleting an account removes**. Generated 2026-12-27.

A Smart Readlist files new saves only. This change lets a reader ask it to check the unread articles they already have. One press starts one check, and a worker runs that check in short steps until nothing is left, the day's limit is used, or the check stops.

- **Its own queue:** a long check never waits in front of the queue that matches new saves.
- **The worker feeds itself:** each step publishes a progressed event, and that event comes back to the same queue as the next step. Lambda's recursive-loop detection would cut this chain, so the function is set to allow it.
- **The press is drawn ahead of its code:** this capture was made with the worker and its queue in the tree. The Preferences route that claims the check and publishes the command belongs to the same change and was not in the tree yet.
- **The chain always ends:** every recorded step raises the generation, a message acts only on the generation it names, and the cursor over unread saves runs out.

---

## Legend

Amber with a thick border (`new`) marks everything this change adds: the press, the command, the two events, their rules, the queue, the dead-letter queue, the Lambda, its checks and the check row. Everything else existed before and is shown for context.

![Legend](diagrams/unread-saves-check-legend.svg)

[BPMN image](diagrams-bpmn/unread-saves-check-legend.png) · [Editable BPMN](diagrams-bpmn/unread-saves-check-legend.bpmn)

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
    N["Added by this snapshot"]:::new
```

</details>

---

## End-to-end flow

![End-to-end flow](diagrams/unread-saves-check-end-to-end-flow.svg)

[BPMN image](diagrams-bpmn/unread-saves-check-end-to-end-flow.png) · [Editable BPMN](diagrams-bpmn/unread-saves-check-end-to-end-flow.bpmn)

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

    U["Reader presses Check unread articles on a Smart Readlist's Preferences tab"]:::new --> W["Hutch web: claim the reader's one check"]:::new
    W --> G{{"Another check running?"}}:::new
    G -- "yes" --> BUSY["Back to Preferences, nothing published"]:::system
    G -- "no, claimed at generation 0" --> C["CheckUnreadSavesCommand: userId, runId, generation"]:::new
    W --> ROW[("User-articles table: one check row per reader")]:::new

    C --> B["Shared event bus"]:::system
    B --> R1{{"Rule check-unread-saves-command-rule"}}:::new
    B --> R2{{"Rule unread-saves-check-progressed-rule"}}:::new
    R1 --> Q[("check-unread-saves queue, 210 s visibility")]:::new
    R2 --> Q
    R1 -. "delivery failed" .-> D[("check-unread-saves DLQ + alarm email, no consumer")]:::new
    R2 -. "delivery failed" .-> D
    Q -. "4 receives" .-> D

    Q --> L["check-unread-saves Lambda: one step, batch size 1, recursion allowed"]:::new
    L --> SUB[("Subscription table: read the plan")]:::store
    L --> UA[("User-articles table: definitions, unread saves, standings, filings")]:::store
    L --> ART[("Articles table: crawl states, article text fields, shared save date")]:::store
    L --> AI["DeepSeek: at most 10 calls a step"]:::system
    L --> REC{{"Step recorded only for the run and generation it was sent for"}}:::new
    REC --> ROW
    REC -- "articles left" --> P(("UnreadSavesCheckProgressedEvent: userId, runId, next generation")):::new
    P --> B
    REC -- "done, limit or stopped" --> E(("UnreadSavesCheckEndedEvent: userId, runId, state")):::new
    L -- "4th receive failed: mark the check stopped, fail the record" --> E
    E --> B2["Shared event bus: no rule matches"]:::system
```

</details>

What one message does, by what the check row says when the worker reads it:

| Check row | What the worker does |
|---|---|
| Another run, no row, or a check that ended as `done` or `limit` | Nothing |
| One generation ahead of the message | Publishes the progressed event again, because the step was recorded and its event may be lost |
| Any other generation than the message's | Nothing |
| The reader is on the free plan, or the Smart rule was edited or turned off | Records `stopped` and publishes the ended event |
| No total yet | Counts the articles to check, records the total and publishes the progressed event |
| Otherwise | Checks one page, at most 10 model calls, files the articles that match, and records the counts and the cursor |

| Failure | What happens |
|---|---|
| The model answers none of a step's calls | The step fails and the message is received again |
| One article cannot be checked | It is counted as unchecked and the check goes on |
| The 4th receive fails | The worker marks the check `stopped`, publishes the ended event, and still fails the record, so the message waits in the dead-letter queue. Nothing consumes that queue |

---

## Command → System → Event(s) reference

| Command or event | Source | Handled by | Emits | Triggers next |
|---|---|---|---|---|
| **`CheckUnreadSavesCommand`** (new) | `hutch.api`, on a press that claimed the check | `check-unread-saves` Lambda | `UnreadSavesCheckProgressedEvent` or `UnreadSavesCheckEndedEvent` | The next step, or nothing |
| **`UnreadSavesCheckProgressedEvent`** (new) | `hutch.save-link`, after a recorded step that leaves articles | `check-unread-saves` Lambda, through the same queue | `UnreadSavesCheckProgressedEvent` or `UnreadSavesCheckEndedEvent` | The next step, or nothing |
| **`UnreadSavesCheckEndedEvent`** (new) | `hutch.save-link`, when a check is done, reaches the day's limit or stops | No subscriber | None | Nothing |
