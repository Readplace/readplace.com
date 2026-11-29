---
name: dated-issues-analysis
description: Run, once, the re-check that each open GitHub issue with a due date in its title prescribes, then close the ones that pass with a comment and report the rest, when the user requests that workflow. Triggers on "check the dated issues", "run the due re-checks", and issue titles such as `[2026-11-27] Verify …`, `est. 2026-11-26 — …` or `2026-11-29 checkpoint: …`. Excludes canary snapshot issues and CI-failure issues.
---

# Dated-issues analysis

Follow [CLAUDE.md](../../../CLAUDE.md). A dated issue is a check the owner registered in advance: its body fixes the window, the queries, the thresholds and what each outcome leads to, so the result cannot be argued into a pass afterwards. This skill runs every due one once and acts on what the issue's own table says.

## What an invocation authorises

Discovering this skill authorises nothing. A user invocation requesting this workflow authorises, for due dated issues only:

- read-only queries against production and staging, and read-only `gh` calls;
- the local side effects an issue's own procedure names, such as a local replay or an evidence file written where the issue says;
- a comment on each measured issue, closing the ones that pass, and the follow-up the issue's own outcome table prescribes: a title re-dated to the next checkpoint, or the follow-up issue it names.

It is one pass, not a loop. A check that does not pass is reported, not repaired: no code change, commit, deployment, recrawl, redrive, account cleanup or deletion. Ask first.

## Find the due issues

List the open issues with `gh issue list` and keep those whose title carries a date the owner set for a re-check. An issue is due when that date is today or earlier in Sydney time, the clock the issues use.

| Title | Due date |
|---|---|
| `[2026-11-27] Verify …`, `est. 2026-11-26 — …`, `2026-11-29 checkpoint: …` | The date shown |
| `… baseline 2026-11-03, re-verify … on 2026-12-03` | The re-verify date, not the baseline |
| `… (not before 2027-01-31)` | That date |
| `[… canary 2026-11-28] …`, opened by the Actions bot | Not a dated issue: the date is the snapshot's day. The failed-articles snapshot belongs to the [canary-analysis skill](../canary-analysis/SKILL.md) |

Save each due issue to its own file in the run directory, body and every comment: later comments move the window, record the deploy time it starts from, or re-date the checkpoint.

The run directory is a dated subdirectory of the Git common directory (`git rev-parse --git-common-dir`), where the canary-analysis skill keeps its ledger: private, untracked and durable. The saved issues, findings, raw results and rulings all go there. A reboot can clear the session scratchpad, and once the logs behind an open issue expire these files are the only evidence left.

Run this before a window's logs age out. Most log groups keep 30 days, so a check run after its date loses the start of its window: on 2026-11-28 one issue, run five days late, had lost 4 of its 28 days, and it closed only because a sibling issue had reported those days a month earlier.

## Run shape

Invoking this skill is the request for this fan-out, sized as CLAUDE.md's "An agent is sized to finish inside one context" requires.

| Stage | Who | What |
|---|---|---|
| Scout | The invoking session | Lists and saves the due issues, and confirms the cloud profiles and `gh` answer |
| Measure | One agent per due issue, on the coding-task model and effort of CLAUDE.md's model table. A review too large for one context is split into parts, one agent each | Runs that issue's procedure and writes a findings file |
| Judge | One call on the reasoning model at the effort that table sets, named on the call | Tries to refute each verdict against the issue's own rule, and writes the final comment text |
| Act | The invoking session | Posts, closes, re-dates and reports |

**Private material.** Some issues keep part of their method off GitHub: private notes, a fixture record, an evidence package. During the scout, grep the saved issues for it and ask the user where each lives before launching. On 2026-11-28 two of eight agents searched for theirs and did not find it, and one check could not be made.

**The measuring brief** gives the path of the saved issue, never its text, and tells the agent to:

- follow the issue exactly, changing no threshold, window, floor or denominator;
- read each log group's retention and state the span of the window the logs still cover;
- prove a filter against a count the issue already records before trusting a zero;
- before reporting that a share moved, look for one burst behind it: on 2026-11-28 a five-minute mass recompute, 149 of 353 completions, made a 74% share read 42%;
- write nothing to GitHub or the cloud, and keep a copy of any local file it replaces;
- save the raw result behind every number in the run directory: the judge cannot check a figure that has no file behind it;
- write a findings file holding the preconditions, the measurements, the coverage limits, each row of the issue's table beside its measured value, a verdict, the prescribed action and a draft comment.

**The judge** reads only the saved issues, the findings and the raw files. Three rulings from 2026-11-28 it must repeat:

| Finding | Ruling |
|---|---|
| The logs have lost part of the window | A share over a window with a minimum length can pass on what remains. An absolute count over a fixed window is a lower bound, and a substitute measure the issue never named does not close the gap: that is the owner's decision |
| The lost part was counted earlier | An issue from the same plan may have reported the same lines by the same filter while the logs held them: search the closed issues before leaving the gap to the owner. Such a count closes the gap when the retained logs reproduce it exactly over the span both cover; it is an earlier run of the issue's own measure, not a substitute |
| A step could not be run | INCONCLUSIVE or NOT-ANALYSABLE. FAIL needs a measurement that contradicts what the issue verifies |

## Verdicts

| Verdict | Meaning | On GitHub |
|---|---|---|
| PASS | Every element of the issue's close condition is measured over its window | Comment with everything the close condition lists, then close |
| FAIL | A row that prescribes a follow-up fired | Comment the measurement and do what that row says; the issue stays open unless the row closes it |
| INCONCLUSIVE | Measured, but the rule cannot be decided | Comment the measurement and what was missing; re-date the title when the issue gives the next checkpoint |
| OWNER-DECISION | Measured, and the issue ends in a decision | Comment the numbers each decision rests on; leave open |
| NOT-ANALYSABLE | A precondition or access is missing | Comment the blocker and re-date the title when the issue asks for that; otherwise report only |
| NOT-DUE | The issue fixes a later hour or window end | Nothing |

A re-dated checkpoint is a new title date plus a comment that says what the next run needs. Do not rewrite an issue's body.

## Before posting

The repository is public. Read every comment for a URL, host, title, reader id, email, token, bucket name or key, and post counts and shares only. Post as the account `gh api user` names, after confirming it is the owner's.

## Report

End with one row per due issue, then the dated issues not yet due with their dates. Name every decision left with the owner, and the date an open issue's logs start to expire when the findings give one.

| Issue | Verdict | Measured | Action taken | Next checkpoint |
|---|---|---|---|---|
