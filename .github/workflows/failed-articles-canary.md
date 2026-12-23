# Failed Articles Canary Investigation

You have been triggered because the `Failed articles canary` workflow surfaced one or more articles in the production DynamoDB articles table whose state machines reached a **terminal error** outcome:

- `crawlStatus = failed` — crawl exhausted its retry chain and the DLQ handler flipped the row.
- `summaryStatus = failed` — summary generation exhausted its retries (likely DeepSeek or an upstream LLM error).

`crawlStatus = unsupported` and `summaryStatus = skipped` are NOT failures — they are complete, *supported* terminal outcomes, and the canary does not surface them. `unsupported` is a deliberate determination that the URL is a content type the product does not render (e.g., an image); `skipped` is the summary worker intentionally producing no summary (content too short, crawl failed first, etc.). The canary derives this split from `classifyCrawlOutcome` / `classifySummaryOutcome` in `src/packages/article-state-types/`.

This canary produces a **debug worklist**. A successful scan can find failed articles for the operator to investigate.

Only articles with a recorded full-processing admission for the latest attempt qualify. Deferred-only imports and unverifiable history are excluded. Summary failures hidden by the reader are excluded.

## Address categories

A crawl failure is not reported when the address the reader submitted is in one of eight categories. Two of them, Profile address and Account page, also read the address the link was found to lead to. Each rule holds for any article, so a page of one of these kinds needs no pattern and no exact key. The owner approved the first four on 23 December 2026, when 54 of the 406 exact keys were single homepages and subscribe pages. Later that day the owner approved the last four and the newsletter click IDs in the Homepage rule, when 25 of the remaining 331 keys were such pages.

| Category | An address is in it when | Why its crawl failure is not reported |
|---|---|---|
| Homepage | The path is `/`, every query parameter is a `utm_` campaign tag or a newsletter click ID (`_bhlid`, `embedding_publication_id`), and the fragment holds no `/` | It is a site's front page, not one article, so a failed crawl of it loses no article |
| Subscribe, sign-in or sign-up page | A path segment is exactly `subscribe`, `login`, `signin`, `sign-in`, `signup`, `sign-up` or `register`, and the query carries no other page's address | The page is a form, not an article |
| Refused address | The product's save validator refuses it: a private-network or loopback host, a scheme other than `http` or `https`, or a malformed host | No crawl can reach it, and a new save of it is refused |
| Signed storage link | The query carries an S3 or CloudFront signature and its expiry | The storage host refuses the link once the signature lapses, and a recrawl fetches the same link |
| Private conversation | The address is `chatgpt.com/c/` and an ID, or `t.me/c/` or `telegram.me/c/` and a number | Only someone signed in to that conversation can open it, so no crawl can read it |
| Substack tag or section list | The host is one name under `substack.com`, and the whole path is `/t/` or `/s/` and one segment | It is a list of posts, not one article |
| Profile address | The whole path is `/@` and a name of letters, digits, `_` and `.`, on any site, and the fragment holds no `/` | It is an account's profile, not one article |
| Account page on Facebook, Instagram or Pinterest | The host is `facebook.com`, `instagram.com` or `pinterest.com`, with or without `www.` or `m.`, or Pinterest with a two-letter country prefix, such as `uk.pinterest.com`. The whole path is one account name, and the fragment holds no `/` | It is an account's page, not one article |

- The category is read from the submitted address (`originalUrl`), not from the stored key. The key drops a fragment and a newsletter issue's scheme, so it can look like a homepage or a refused address when the submitted address is neither.
- Profile address and Account page also read the landed address (`displayUrl`), where the link's redirects ended. It counts only when its host differs from the submitted host, not counting a leading `www.` or `m.`. 12 of the 25 keys were newsletter links that led to such a page. The row does not hold the steps in between, so a link that reached a post and was then sent on to the account's page is left out too.
- One path segment on Facebook, Instagram or Pinterest is not an account name when it holds no letter, is one of the sites' own page names, such as `watch`, `reels` or `groups`, or ends in `.php`, `.htm`, `.html`, `.asp` or `.aspx`. It is not one either when the query names a post or another page (`story_fbid`, `fbid`, `v`, `id`, `next`, `u` or `url`). The letter matters because a Page post's [permalink](https://developers.facebook.com/documentation/pages-api/posts) is `facebook.com/` and the post's number.
- A private conversation stays reported when the failure is the reader's own capture being unreadable (`capture-unreadable`). The capture is the one copy that can be read, so that failure is ours to fix.
- A category leaves out the crawl failure only. A summary failure on a page whose crawl succeeded is still reported: 871 readable production rows were in one of the eight categories on 23 December 2026.
- These stay reported:
  - a newsletter issue
  - a homepage, profile or account address whose fragment holds a route, such as `#posts/some-article`
  - a sign-in address whose query carries another page's address, such as a return link to an article
  - a `/@` address whose name holds a hyphen or a comma, such as an article at `/@team-some-article` or a map position, on any site other than Facebook, Instagram and Pinterest
  - an account name on another Facebook or Pinterest host, such as `business.pinterest.com/some-name`
  - a link that only led to a page in one of the other six categories
- The rules are in the canary package's module that names the categories. Grep its non-test scripts for `subscribe-or-sign-in-page`.

## Exact-key exceptions

The initial list covers 197 articles from [#1456](https://github.com/Readplace/readplace.com/issues/1456). It includes 62 login, share, subscription or account pages, 56 apps, indexes, storefronts, profiles or other non-article destinations, 40 access refusals or challenges, and 39 redirect notices. A new article in any of these groups remains eligible for the report unless its own key is added or its address is in an address category above.

Three individually approved keys from [#1491](https://github.com/Readplace/readplace.com/issues/1491) with no verifiable article-specific access history bring the list to 200. Later individually approved keys, among them non-article pages and works open only to registered readers from [#1548](https://github.com/Readplace/readplace.com/issues/1548), bring it to 218. Seventeen keys from [#1566](https://github.com/Readplace/readplace.com/issues/1566) whose stored URL carries an HTML-escaped `&amp;` separator written by the link's source, not by Readplace, bring it to 235. Two more from the same issue, a non-article source file and a hostname with no site behind it, bring it to 237. Four non-article pages from [#1571](https://github.com/Readplace/readplace.com/issues/1571) bring it to 241. By 23 December 2026 the list held 406 keys. That day it went to 331: 54 keys whose address is in an address category were removed, and 21 whose article no longer qualified. Four keys from [#1690](https://github.com/Readplace/readplace.com/issues/1690) then brought it to 335, and 25 were removed once the last four address categories and the newsletter click IDs covered their pages, so it holds 310. All other rows with missing access history still follow the ordinary eligibility rules.

Keep the canonical JSON array in private storage. For each individually approved article, add the lowercase SHA-256 hex digest of the raw DynamoDB `url` key encoded as UTF-8, preserving the key's case and every character. Use the physical key as stored, without formatting it as a URL or substituting `originalUrl`. Keep the entries unique and read the keys in a private local session.

The scan requires `FAILED_ARTICLES_IGNORED_KEY_HASHES`. Use `[]` for an intentionally empty list. For a local run, set `ignored_key_hashes_file` to the path of the private JSON file. Use the same environment variable alongside the usual canary settings.

```sh
FAILED_ARTICLES_IGNORED_KEY_HASHES="$(cat "$ignored_key_hashes_file")" \
  pnpm nx run @packages/check-failed-articles:check-failed-articles
```

GitHub Actions secrets are write-only. After updating the private copy, replace the full secret in the `prod` environment from that file.

```sh
gh secret set FAILED_ARTICLES_IGNORED_KEY_HASHES --env prod < "$ignored_key_hashes_file"
```

## Reviewed access history

Use the optional `FAILED_ARTICLES_REVIEWED_ACCESS` prod secret to retain access history independently verified from multiple records when the canary's live evidence is incomplete or has expired. Keep a private JSON array of `[digest, category]` pairs with one entry per digest. Compute each digest as lowercase SHA-256 hex of the UTF-8 bytes of `JSON.stringify([physicalArticleKey, savedAt, fullCrawlRequestedAt])`. Preserve the exact stored strings. A new save or processing admission has a different digest.

The accepted categories are `signed-in-reader-opened-before-failure`, `public-reader-opened-before-failure`, `readlist-admission-reader-history-incomplete`, `authenticated-submission`, `scheduled-digest-preparation` and `operator-recrawl`. For a reader open, match both the event and the terminal failure to the saved lifetime and processing attempt, and check that the open precedes the failure. For an admission category, confirm the trigger for that exact admission. A readlist admission counts under the readlist group, which records that a readlist started the crawl and no reader open was confirmed. With the secret unset or empty, or set to `[]`, the report uses live evidence. Confirmed reader opens from either source take precedence and count once per route.

After updating the private copy, replace the full secret in the `prod` environment.

```sh
gh secret set FAILED_ARTICLES_REVIEWED_ACCESS --env prod < "$reviewed_access_file"
```

## Your Task

1. **Read the issue, then its report.** The issue shows totals by recorded access, failure axis and stored-reason kind, plus a **Report (admins only)** link. The admin report shows each row's access group, URL, axes, stored reason, saved and fetched times and Recrawl button. Older reports may lack the access group. The axes tell you which state machine terminated unsuccessfully.

2. **Group by root cause.** Multiple rows usually share the same cause — a single Cloudflare fingerprint change can fail hundreds of URLs. Cluster the report's rows before recommending fixes:
   - By **failure-reason kind** (`http-error:403`, `non-html-content:application/pdf`, `exhausted-retries`, `crawl-failed`, etc.).
   - By **host/domain** (`medium.com`, `substack.com`, `nytimes.com`).
   - By **axis** (crawl vs summary).
   - By **recorded access** for the saved lifetime and latest processing attempt. The reader-open group counts opens recorded before admission, signed-in reader requests that triggered admission, and independently verified opens before the terminal failure for that attempt. The issue shows both route counts and their overlap. The admin report shows the confirmed routes on each row. Confirmed readlist admissions have separate groups for sufficient evidence of no recorded reader open and incomplete reader history. A crawl a logged-out reader started by saving through `/view` has its own group. Other verified triggers have their own groups. Opening the signed-in reader on a supported client can trigger a local HTML capture. Confirming an upload requires separate evidence.

3. **Do not edit the issue.** This canary's workflow skips its scheduled scan while an open tracking issue exists — the operator closes the issue manually once they have worked through the backlog. Closing is the operator's signal that the worklist is processed.

## Important Guidelines

- Follow ALL CLAUDE.md guidelines.
- **Never copy a reader's URL, user id or token into an issue, comment, commit or log line.** The repository is public. Cite a row by its number on the report, and name a host only when the host itself is the finding.
- **Keep the exact-key and reviewed access lists private.** Share aggregate counts in issues, comments, commits and logs.
- **Read the report's rows, and any row's production record, in a local session or an admin's browser, never through `@claude` in GitHub Actions.** The `@claude` listener's run log shows every tool result, and that log is public.
- **The stored `crawl-failed` / `summary-failed` reason strings on each row are the most direct signal of root cause.** Read them before reaching for logs. The schemas live in `src/packages/article-state-types/` (`CrawlFailureReasonSchema`, `SummaryFailureReasonSchema`).
- **Never edit `src/packages/check-failed-articles/scripts/exclude-patterns.ts` to make the canary quiet.** Each entry must represent a class of URL that is genuinely unsupported by product policy. Adding a fixable failure URL silently hides the regression and tomorrow's cron emits a shorter (misleading) list. The same holds for the address categories: adding or widening one needs the owner's decision.
- **Never switch `collect-failed-rows.ts` back to a table `Scan`.** It queries the `failed` partitions of the status indexes.

## Applicable Skills

- **git-commit** (`.claude/skills/git-commit/SKILL.md`) — Conventional Commits format for any fix commit.
- **test-driven-design** (`.claude/skills/test-driven-design/SKILL.md`) — when the fix touches the crawl/summary state machines.
- **crawl-pipeline-rca** (`.claude/skills/crawl-pipeline-rca/SKILL.md`) — for diagnosing the command → event → handler chain that produced a `failed` terminal state.
- **infrastructure-design** (`.claude/skills/infrastructure-design/SKILL.md`) — when the root cause is an IAM grant, EventBridge rule, SQS binding, or other Pulumi-managed wiring.
