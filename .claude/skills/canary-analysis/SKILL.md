---
name: canary-analysis
description: Iteratively analyze and fix the highest-percentage causal categories in the failed-articles canary when the user requests that workflow. Excludes stuck articles and pipeline-health canaries.
---

# Failed-articles canary analysis

Follow [CLAUDE.md](../../../CLAUDE.md) and the [failed-articles investigation contract](../../../.github/workflows/failed-articles-canary.md). Ordinary automatic discovery remains enabled; discovering this skill alone authorizes no mutations. A user invocation requesting this workflow authorizes end-to-end fixes, tests, atomic commits on `main`, push, watching matching CI, production deployment and Visual Review, recrawl and content verification, and the snapshot close/rescan cycle below. Ask before adding product capabilities or expanding access.

This invocation's explicit close/rescan policy replaces **only** the investigation contract's manual-close instruction. Never edit issue bodies or comments, or send messages. Keep all other privacy and product constraints.

## Find terminal render failures outside the canary

A reader open or the admission triggered by loading an article on a readlist page can bring a failed attempt into the canary. When asked which other crawls exhausted rendering, including articles with no recorded load, query the production render worker’s source log group `/aws/lambda/render-crawl-command-handler` in `ap-southeast-2`. Select the investigation window in CloudWatch Logs Insights.

```sql
fields @timestamp, url, saveAttemptId, httpStatus, detail
| filter level = "WARN" and event = "render-crawl-exhausted"
| sort @timestamp desc
```

For historical attempts before the warning was introduced, filter the same group by `stream = "parse-errors" and reason like /^render-failed:/` and display `reason`. Each warning identifies an exhausted render attempt. To identify the articles still affected, check the current article state and latest attempt. To find attempts without recorded reader or readlist demand, compare the same saved lifetime and attempt with the canary’s access and admission evidence. Mark incomplete history as unknown. Keep article URLs in the private investigation.

## Establish a bounded run

Before work on startup or resume, read [runtime controls](references/runtime.md) and use the native Ask facility to establish the ending trigger unless the user's instruction is already unambiguous. Finite criteria include a quota threshold, deadline/duration, N completed categories, or no actionable categories. Multiple selected limits apply with **OR** semantics. Only for a quota-based trigger, confirm actual quota bucket(s) and remaining versus used semantics: **25% remaining means 75% used**.

Persist confirmed scope and stop rules across resumes. A new invocation requires the user's choice of stop rule. On resume, revalidate outstanding obligations; never silently clear a latched trigger. **Only when the agreed trigger includes a quota threshold**, revalidate telemetry freshness and check authoritative quota before costly phases or agents and between categories. Missing, stale or unreliable quota telemetry then requires asking and **pausing**, even midcategory, with outstanding verification/rollback checkpointed. A timestamped user reading is manual evidence: ask anew at the next required quota checkpoint. Other stop rules require no quota telemetry or invented quota threshold.

Evaluate **all configured criteria** before and after costly phases, before handoffs, immediately before selecting a hypothesis, and after each category refresh. During long reasoning, check cooperatively at tool/evidence-batch boundaries; carry this obligation in every handoff. Use the current clock for deadline/duration, the ledger for completed-category count, reconciled dispositions for no actionable categories, and authoritative quota readings only when applicable.

When a trigger fires, latch it and start no new hypothesis or category. Finish the already-selected hypothesis, including implementation, delivery, verification or revert still required. This **wrap-up** ends only at a result: the change retained with its verified production outcome reported, or reverted with the revert delivered. "Shipped, verification pending" is a checkpoint, not a result. Do not stop there, and do not hand verification back to the user as the outcome. If no hypothesis has been selected, checkpoint/report a diagnosis-only deferred exit without starting an experiment: award no completed-category credit and do not close/rescan solely for that deferred diagnosis. User **STOP** has this same meaning; an explicit **stop immediately** overrides it and requires an immediate checkpoint. Hard limits or access loss may prevent cleanup: record rollback-required, never imply a clean exit, and resume cleanup before new work.

## Runtime roles and private checkpoint

Resolve supported model IDs at runtime; use available delegation or switch facilities with a self-contained evidence brief. Per-category reasoning, RCA, acceptance design and verification judgment use Claude **Fable at the effort the [CLAUDE.md](../../../CLAUDE.md) model table sets, named on the call**, with **Opus Max** already authorized when Fable is unavailable, or Codex **Astra**. Code, tests and reverts use Claude **Opus 5.5 medium** or Codex **Sol**. Respect a narrower user selection; ask if no authorized model or required facility is available, rather than silently substituting. See the runtime reference for quota and handoff details.

The parent runs a heavy check only while the heavy tasks already running (other sessions' checks and busy self-hosted runners) are below the cap in the [CLAUDE.md](../../../CLAUDE.md) section "Delegated agents never run the full check", counted as that section describes. Never delegate a full check or a commit that fires its hook. Follow repository checks and hook policy; do not bypass hooks.

Resolve the Git common directory with `git rev-parse --git-common-dir` (relative output is relative to the current directory). Store a durable private ledger in a run subdirectory there, never in `/tmp` or tracked logs. Persist before every handoff, mutation and pause:

- Baseline and current unique article identities; run/issue links; changing report row-number mappings; baseline, new and regressed cohorts separately.
- Category evidence, primary cause, independent per-axis status, hypothesis/attempt, frozen affected cohort and acceptance criteria, before/after observations.
- Commit and deployment revisions; verification, partial-revert dependencies, rollback and refresh obligations; next action.
- Confirmed scope, stop rule and quota bucket(s), source/metric/time, freshness assessment and persistent trigger latch.

Keep identities and raw evidence local. Never publish reader URLs, IDs, tokens or raw logs in issues, commits, output or public tools. Production rows must never pass through public Actions or `@claude` tools. Public summaries use aggregate evidence and report row numbers scoped to their snapshot.

## Shared attempt history

Read [results.md](references/results.md) on every startup or resume and before selecting a hypothesis. For a matching category or approach, read the linked attempt and revert commits and any available private checkpoint. Do not repeat an approach unless new evidence addresses its recorded failure or blocker; record what changed in the private ledger first. Local-only and blocked attempts are not disproven fixes.

Update that file after each attempt's disposition or significant verification/revert update, and before handoff or exit. Keep one concise Markdown table row per attempt, preserving earlier attempts when trying a different approach. Group rows by run/date and state each run's recovery denominator. Use the five-column format below. In `Commit(s)`, link the original attempt and explicitly state whether it was reverted, linking the revert when present; identify uncommitted work as such. In `Verified outcome`, state the result, reason and significant learning in plain text.

Keep detailed rationale, implementation and validation in the original attempt and revert commit messages, with private evidence in the run ledger. For uncommitted attempts, preserve the detailed record and any reusable patch privately. Keep the shared table public-safe; do not copy raw evidence into it.

## Build and rank the worklist

Read the latest relevant tracking issue, its admin report and current production state locally. Discover the workflow by the exact name **Failed articles canary** and tracking marker `<!-- CLAUDE_FAILED_ARTICLES_FIX -->`. Its zero exit code means the worklist command completed, not that no failures exist. An open marked tracking issue makes the workflow skip scanning, so a green run while one is open reports nothing. From 7 to 11 November 2026 six runs skipped this way while 219 new rows qualified.

The worklist is what a real scan reports, and a failed article is reported only when it qualifies under the investigation contract (its paragraph beginning "Only articles with a recorded full-processing admission"). An automatic save's paid crawl legs wait until a reader sees the article, so a failure with no admission is a crawl that was never fully tried, not one a reader met. Such an article joins the worklist when a reader's own action asks for the whole crawl and it fails again. On 12 November 2026 the report fell from 2,764 rows to 257 under this rule, and the owner chose to work the new report only: do not rebuild the older backlog from production. Changing what qualifies is the owner's decision; ask, with the evidence.

A save that ends on HTTP 429 is reported as `blocked (rate-limited)`, never `HTTP 429`, so search reports by that label. Twice, on 13 and 19 November 2026, a search for `HTTP 429` found nothing in 40 reports while 27 of them held the label.

Assign one primary causal category to each unique unresolved article; retain secondary independent axes. A summary failure caused by the crawl is not another article. Use every unresolved article on the worklist, including blocked ones, as the denominator; report count and percentage. Establish real causes from evidence: heterogeneous reason labels can share a cause, and `parse-error` alone is not an RCA. Keep unknown causes separate; do not invent causes or exact population percentages from samples.

Production usually keeps a copy of each page a crawl received, beside the article's stored body. Read it before deciding where a failed link leads or what it holds: the failure record names the page without showing it, and today's answer can be another page. On 23 December 2026, 281 of 356 failed articles had one, and with those copies 39 of 43 undecided exclusions were settled. To find the copies, grep the workspace's non-test TypeScript for `.candidates/`: the function that holds it builds their key prefix. Never copy or quote one that is a reader's own capture (`tier-0`).

Investigate the largest remaining failure groups first and establish the reach of a shared mechanism across the current worklist before selecting a fix. Prioritize a causal subcategory that can recover a majority of failures when the evidence supports one; otherwise select the largest supported actionable subcategory and state its actual coverage. Larger groups whose causes are still unknown remain priority investigation work. Do not let a small, already-understood fix outrank them merely because it is easier to implement or verify. Break equal-impact ties by oldest affected article.

Do not start one- or two-article repairs while a larger failure backlog remains. Defer those leads and spend diagnosis on broader causes first. If no broader repair can be supported, report the evidence and blockers instead of silently moving on to tiny fixes. A later explicit user priority can change this rule. A priority change does not abandon an already-selected experiment: finish its required production verification or delivered revert before selecting another repair.

Re-rank after every disposition. A repaired crawl can expose an independent summary category. Preserve baseline versus new/regressed counts. Pareto ranking prioritizes recovery; a flat distribution is not the goal.

## Complete one category

1. Apply the mandatory [crawl-pipeline-rca skill](../../../.claude/skills/crawl-pipeline-rca/SKILL.md) to **each** category, loading it when not already in the assigned reasoning agent's context. Read stored reasons first, then logs; trace the actual affected entry path, every hop, terminal-state writer and deployed retry budget. Discover implementation by behavior/contracts, not guessed names. Read [test-driven-design](../../../.claude/skills/test-driven-design/SKILL.md) and [git-commit](../../../.claude/skills/git-commit/SKILL.md); conditionally read [infrastructure-design](../../../.claude/skills/infrastructure-design/SKILL.md), [web](../../../.claude/skills/web/SKILL.md) or [e2e-testing](../../../.claude/skills/e2e-testing/SKILL.md) when relevant. Use this existing `.claude/skills/canary-analysis` directory and resolve documentation links from here. Read only relevant skills.
2. Freeze the affected cohort and acceptance criteria before changing anything. Pursue one isolated, evidenced hypothesis at a time; create a meaningful regression and minimal fix. Do not retry the same hypothesis without new evidence. Record blocked, unsupported, inaccessible, unverified and ineffective outcomes separately, with evidence and a revisit condition. Incomplete or inconclusive verification is **not** unfixability.
3. Have the implementation role write code/tests; the parent runs prescribed checks and commits atomically to `main`. Push and watch CI, production deployment and Visual Review for the **exact commit**, resolving failures before claiming delivery. Do not credit support plumbing as an independent recovery.
4. Before a production attempt, discover the deployed retry, polling and end-to-end budget and set a bounded verification window. Secure the access that verification needs, such as an admin session for the recrawl page, while CI runs, not after deployment: a recrawl blocked on sign-in stalls wrap-up. Inspect a fresh recrawl through the actual affected path. Compare actual canonical, rendered and hosted content to the intended source. Verify **every** claimed recovered row, without extrapolation. `ready`, HTTP 200, old content or report disappearance alone proves nothing. Depending on the failure, check original image bytes, completeness, text formatting, ordered collections, mail links or definitions. Track crawl recovery, summary recovery, full recovery and legitimate unsupported/skipped outcomes separately.
5. Before moving on, revert experiments with zero **or unproven** verified benefit. Preserve a proven partial fix and its necessary dependencies using a narrow partial revert. Use forward revert commits, never history rewriting. Run checks, verify matching deployment and regression outcomes after reverts, including partial reverts. Leave no ineffective experimental code on `main`. If cleanup cannot finish, checkpoint rollback-required visibly; cleanup precedes any new work.

Before manually replacing a production article with an alias, check the source article key for saved links and readlist copies through the user-articles `url-index`, and for unexpired holds through `removedUrl`. Holds use a generated `url`, so the index alone misses them. If references remain, keep the article row until the repair preserves those references. Before writing, back up the affected rows in the private run directory and record the source and target keys, UTC timestamp, and backup path in the private ledger. Record the result there after verifying the repair.

## Replace the tracking snapshot

Complete a category by recording a verified fix, completed rollback, or evidenced reported disposition (unfixable, blocked, unsupported, inaccessible or unverified), then performing one snapshot refresh and reconciliation. Unverified experiments still require the cleanup above. After recording the disposition, persist the ledger, close the current tracking snapshot, and dispatch a fresh failed-articles scan. Closing with unresolved articles is authorized here specifically to replace the snapshot, not to claim recovery. Carry every unresolved identity that still qualifies forward, including articles omitted by the report. An identity that left the report because it no longer qualifies is recorded as out of scope: neither carried forward nor recovered. Preserve dispositions and revisit conditions across snapshots: unchanged blocked rows do not justify another attempt or increment the completed-category count again. Count a category once per genuinely new completed disposition, not once per appearance in a report.

Verify that a real scan executed and link its run and resulting issue. A skipped or failed run is not fresh evidence: checkpoint the refresh failure and investigate without a dispatch storm. Zero rows is meaningful only after an actual scan; reconcile stable identities against current production. Absence is never recovery evidence. Never weaken excludes, lookback, the status-index queries (the project with the `check-failed-articles` target never falls back to a table `Scan`) or outcome classification to quiet the canary. When only blocked categories remain, report and stop rather than starting more categories.

## Ignore what no code can fix

When no actionable category remains, add every unresolved row whose evidence shows that no code change could recover it to the exact-key ignore list before stopping. Such rows include login and sign-in walls, bot refusals by policy, challenges that refuse every egress path, DRM or encoded viewers, apps, and pages that are not articles. On 21 December 2026 a run stopped with 17 such rows still reported. Each later run would have read them again and found nothing new. The owner then made this a standing part of the workflow, replacing the earlier approval asked for each key.

| Row | Ignore? |
|---|---|
| No code could fix it, with recorded evidence | Yes |
| Blocked with a revisit condition that code, infrastructure or a new egress path could meet, such as a host rate-limiting our egress | No: it stays reported |
| Waiting for an owner decision | No |
| Cause unknown, or verification incomplete | No |
| The paid unlocker never answered: its fetch and its render both failed after waiting | Only after a recrawl on a later day also gets no answer |

Some crawl failures never reach the report, so they need no key. The [investigation contract](../../../.github/workflows/failed-articles-canary.md) defines eight address categories: a homepage, a subscribe, sign-in or sign-up page, an address the product refuses to save, a signed storage link, a private ChatGPT or Telegram conversation, a Substack tag or section list, a profile address on any site, and an account page on Facebook, Instagram or Pinterest. The last two also cover a link on another site that leads to such a page. On 23 December 2026 the owner approved the eight categories in place of 79 ignored keys. A page of one of these kinds is still reported in two cases. Its address sits just outside the category, such as a sign-in address that carries an article's address, or a profile address whose name holds a hyphen: judge it by the table above. Or it is a private conversation whose reader's own capture was unreadable: that failure is ours to fix, so never ignore it.

- Silence is not a refusal. A 403, a 429, a challenge page or an instant failure is an answer. On 24 December 2026, 17 ignored articles had only unanswered unlocker calls behind them, and 12 of them were readable after a recrawl. Record such a row as "the unlocker did not answer", with the dates of its runs, never as refused on every egress path.
- Before replacing the secret, check that its update time is the one your copy was made from. Another session may have changed the list since; if it has, start from that session's copy.
- Follow the exact-key procedure in the [investigation contract](../../../.github/workflows/failed-articles-canary.md) (its section on exact-key exceptions): update the private hash list, then replace the full prod secret from it. Carry the newest private copy forward from the latest run directory under the Git common directory.
- Record each key's reason and the list's size before and after in the private ledger. Add the count and the reasons by group, never the keys, to [results.md](references/results.md). An ignored key earns no recovery credit.
- Then close the snapshot and dispatch one fresh scan. Confirm that no ignored key returned before you stop.
- This is the documented exact-key mechanism, not a weakened exclude. Never broaden it into a host or pattern rule, and never add or widen an address category. Only the owner decides one.

## Every exit

On success, limits, user stop, blocked or interrupted work, persist the checkpoint, update [results.md](references/results.md), and provide the same public-safe, commit-linked attempt rows:

| Category | Fix retained | Commit(s) | Verified outcome | Recovery share |
|---|---|---|---|---|

State the denominator of **unique verified recovered articles**, attributing each article once. Report later second-axis recoveries without duplicate credit; distinguish fully recovered from partial recovery and supported terminal classifications. With zero verified recoveries, use `n/a` shares. Do not convert legitimate unsupported/skipped classifications into content-recovery credit.

Use one row per attempt for retained and reverted work, including the reason, significant learning and any revisit condition. Briefly state the stop reason, last metric and timestamp, checkpoint location, and pending deployments, verification, refresh or cleanup. If interrupted before a commit, say so explicitly. Report only verified outcomes, with the limits of the evidence.
