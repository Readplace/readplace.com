# Both media-release rules can reach their queue

Captured from the **uncommitted working tree** over base commit `b5c3a5b1e` (`main`), whose 2026-12-24 subject is **docs: record the later address categories and the YouTube rule**. Generated 2026-12-24.

The `media-release` Lambda releases a private item: it deletes the stored content of an upload once its owner has let go of it. Two messages reach it: `LinkDequeuedEvent`, for private item URLs, and `ReleaseHeldUploadCommand`, when the 30-day hold left by a bulk remove expires. This snapshot records how it subscribes to them.

| | Before | Now |
|---|---|---|
| Subscription | Two, one per message, on the same queue | One, `hutch-media-release`, listing both messages, each with its own optional filter |
| `media-release` queue policy | Two resources, each writing the whole policy. The live queue admitted only `release-held-upload-rule` | One policy, admitting `hutch-media-release-rule` and `release-held-upload-rule` |
| `media-release` DLQ policy | The same: only `release-held-upload-rule` was admitted | One policy, admitting both rules |

An SQS queue holds exactly one policy, so the last write won. A `LinkDequeued` event that matched `hutch-media-release-rule` could be neither delivered nor dead-lettered. Production metrics show this happened once, on 2026-11-30: 1 matched event, 1 failed invocation, 1 failure to send to the DLQ.

- **Unchanged:** the rule names, the targets, the queue, the DLQ and the Lambda.
- **For one deploy:** the superseded resources `release-held-upload-queue-policy` and `release-held-upload-dlq-policy` stay declared with the same merged document and are retained on delete, so neither their update nor their later removal narrows what the queue admits.
- **Guard:** the shared event-bus component refuses to give one queue its EventBridge policy twice in a stack program.

The previous record of this flow is [the 2026-11-05 snapshot](../2026-11-05-1088d9c6a/private-item-release.md). It predates the hold, the command and four of the eight release steps, all of which were already in the base commit and are drawn here without highlight.

---

## Legend

Amber with a thick border (`new`) marks what this change alters: the single subscription, the queue policy and the DLQ policy. Everything else is existing behaviour shown for context.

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
    N["Changed by this snapshot"]:::new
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

    U1["Reader deletes a saved item"]:::command --> W1["Hutch readlist delete: drop the reader's save"]:::system
    U2["Reader takes a newsletter link out of a readlist"]:::command --> W2["Inbox page: drop the readlist copy"]:::system
    U3["Reader removes newsletter links"]:::command --> W3["Saved-links job: hold the links"]:::system
    U4["Reader runs a bulk remove"]:::command --> W4["Bulk execution in the user-data-jobs Lambda"]:::system

    W1 --> P1{{"Announce the dequeue under this path's own rule"}}:::policy
    W2 --> P1
    W3 --> P1
    W4 --> P1
    P1 --> E(("LinkDequeuedEvent: url, userId")):::event

    W4 -- "private item, not from a named readlist" --> H[("User-articles table: hold with a 30-day deadline")]:::store
    W4 -- "private item, not from a named readlist" --> P2{{"Deadline already passed?"}}:::policy
    P2 -- "no" --> SCH["EventBridge Scheduler: one-time held-upload schedule"]:::system
    P2 -- "yes, publish now" --> C(("ReleaseHeldUploadCommand: marker")):::command
    SCH -- "at the deadline" --> C

    E --> B["Shared event bus"]:::system
    C --> B

    B --> R0{{"Rule inbox-record-link-dequeued-rule: every URL"}}:::policy
    R0 --> IQ[("inbox-record-link-dequeued queue")]:::queue
    IQ --> IL["Inbox record-link Lambda: retract the saved mark unless still saved"]:::system
    IL --> IS[("Inbox saved links")]:::store
    IQ -. "3 receives" .-> ID[("inbox-record-link-dequeued DLQ + alarm email")]:::dlq

    B --> SUB["One subscription: hutch-media-release, two events"]:::new
    SUB --> R1{{"Rule hutch-media-release-rule: private item host only"}}:::policy
    SUB --> R2{{"Rule release-held-upload-rule: no filter"}}:::policy
    R1 --> QP{{"Queue policy: admits BOTH rules"}}:::new
    R2 --> QP
    QP --> MQ[("media-release queue")]:::queue
    R1 -. "delivery failed" .-> DP{{"DLQ policy: admits BOTH rules"}}:::new
    R2 -. "delivery failed" .-> DP
    DP -.-> MD[("media-release DLQ + alarm email")]:::dlq
    MQ -. "3 receives" .-> MD
    MQ --> ML["media-release Lambda, batch size 1"]:::system
    ML --> T1[("Articles table: delete the row")]:::store
    ML --> T2[("User-articles table: claim or clear the hold, delete saves")]:::store
    ML --> T3[("Media table: settle the transcript charge, drop object holds")]:::store
    ML --> S1[("Content bucket: S3 deletes")]:::store
    ML --> S2[("Media bucket: S3 deletes under pending, images, transcripts, objects")]:::store
```

</details>

Each path announces a dequeue under its own rule:

| Path | When it publishes `LinkDequeuedEvent` |
|---|---|
| Delete of a saved item | After the delete, when no other save of the URL by that reader remains |
| A newsletter link taken out of a readlist, when the reader says it does not fit or undoes a choice to keep it | After the readlist copy is deleted, when no other save remains |
| Newsletter links removal | For every link the job holds, and again for links an earlier attempt of the job held |
| Bulk remove | When a removed target has no other save. A private item's hold is written with the removal and its schedule is created first, except for a removal from a named readlist, which gets neither |

A dequeue from a bulk remove that wrote a hold finds it still in the future, so the Lambda retains the item and the scheduled command does the release. A bulk remove from a named readlist writes no hold. When it takes the reader's last save of a private item, the dequeue releases the item at once. The job still counts that removal as restorable for 30 days, and a Restore skips it, because the release deleted the article row a restore checks.

The DLQ policy governs what EventBridge itself sends there when it cannot deliver to the queue. A message the Lambda fails three times reaches the same DLQ through the queue's redrive setting.

---

## What the media-release Lambda decides

![What the media-release Lambda decides](diagrams/media-release-handler.svg)

[BPMN image](diagrams-bpmn/media-release-handler.png) · [Editable BPMN](diagrams-bpmn/media-release-handler.bpmn)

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

    Q[("media-release queue")]:::queue --> L["media-release Lambda: route by detail type"]:::system
    L --> E(("LinkDequeuedEvent")):::event
    L --> C["ReleaseHeldUploadCommand"]:::command
    L -. "unknown type or malformed detail" .-> F["Record fails: SQS retries, then dead-letters"]:::queue
    C --> X["Find the hold rows by marker"]:::system
    X --> UX[("User-articles table, url index")]:::store
    X -- "no row with a private URL" --> DONE["Nothing to release"]:::system
    X -- "each row found" --> P0{{"Hold still set, for this same URL?"}}:::policy
    P0 -- "no: restored or replaced" --> K["retained: nothing deleted"]:::system
    P0 -- "yes" --> P1
    E --> P1{{"Hold deadline still in the future?"}}:::policy
    P1 -- "yes" --> K
    P1 -- "no hold, or expired" --> P2{{"Reader still has a save of this URL?"}}:::policy
    P2 -- "yes, no hold" --> K
    P2 -- "yes, hold expired" --> CL["Clear the hold, if that save still exists"]:::system
    CL --> K
    CL -. "the save went away meanwhile" .-> F
    P2 -- "no" --> CLAIM["Transaction: check no save returned and claim the hold if there is one"]:::system
    CLAIM --> UC[("User-articles table")]:::store
    CLAIM -- "lost to a restore or a new save" --> K
    CLAIM -- "won, expired hold: list saves again, one found" --> CL
    CLAIM -- "won, no save left" --> P3{{"Article row owned by another reader?"}}:::policy
    P3 -- "yes" --> NO["not-owner: nothing deleted"]:::system
    P3 -- "no, or the row is gone" --> S1["1. Purge the stored content"]:::system
    S1 --> B1[("Content bucket")]:::store
    S1 --> S2["2-4. Delete the staged original, book images and transcripts"]:::system
    S2 --> B2[("Media bucket: pending, images, transcripts")]:::store
    S2 --> S5["5. Settle a started transcript charge"]:::system
    S5 --> T1[("Media table")]:::store
    S5 --> S6["6. Delete the article row"]:::system
    S6 --> T2[("Articles table")]:::store
    S6 --> S7["7. Drop the upload's holds on shared media objects"]:::system
    S7 --> T3[("Media table, and Media bucket: objects nobody else holds")]:::store
    S7 --> S8["8. Delete every user-article link for the URL"]:::system
    S8 --> T4[("User-articles table, default and readlist rows")]:::store
    S8 --> REL["released: clear the expired hold, if there was one"]:::system
    NO --> CLR["Clear the expired hold, if there was one"]:::system
    S1 -. "a step throws" .-> F
```

</details>

Any of the eight steps that throws fails the record. The steps run again from the first on the retry, and an article row that is already gone lets them all run.

---

## Command → System → Event(s) reference

| Command or event | Detail | System | Emits | Triggers next |
|---|---|---|---|---|
| Reader deletes a saved item | article, optional readlist | Hutch readlist delete | `LinkDequeuedEvent` when no save remains | both `LinkDequeuedEvent` rules |
| Reader takes a newsletter link out of a readlist | email link, readlist | Inbox page | `LinkDequeuedEvent` when no save remains | both `LinkDequeuedEvent` rules |
| Reader removes newsletter links | the job | Saved-links job, user-data-jobs Lambda | `LinkDequeuedEvent` per held link | both `LinkDequeuedEvent` rules |
| Reader runs a bulk remove | the selection | Bulk execution, user-data-jobs Lambda | `LinkDequeuedEvent` when no save remains; for a private item removed from anywhere but a named readlist, a hold and a one-time schedule, or `ReleaseHeldUploadCommand` at once when the deadline has passed | both `LinkDequeuedEvent` rules; `ReleaseHeldUploadCommand` at the deadline |
| `LinkDequeuedEvent` (rule `inbox-record-link-dequeued-rule`) | `url`, `userId`; every URL | Inbox record-link Lambda | nothing | retracts the saved mark, unless the link is still saved |
| `LinkDequeuedEvent` (rule `hutch-media-release-rule`; **delivery now admitted**) | `url` with the private item host prefix, `userId` | `media-release` Lambda | nothing | no save left and no running hold: releases the owner's item; otherwise retains it |
| `ReleaseHeldUploadCommand` (rule `release-held-upload-rule`) | `marker`, a digest | `media-release` Lambda | nothing | releases each item whose hold is still set and expired, unless a save of it exists again |
