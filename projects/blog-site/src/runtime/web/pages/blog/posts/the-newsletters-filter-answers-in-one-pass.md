---
title: "The Newsletters filter now answers in one pass"
description: "Filtering by newsletter sender walked 4 tables one read at a time, twice a page. The filter, its count and bulk actions now read your saved articles once."
excerpt: "A filter over saved articles answered from the inbox, 4 tables deep, one read at a time."
tldr: "The Newsletters filter, the article count beside it, and any bulk action on a sender selection now answer from your saved articles, in one pass over one table. Until 15 December each of them walked Readplace's stored copy of the inbox and joined 4 tables one database read at a time, about 30,000 sequential reads for an inbox of 1,000 emails holding 30 links each, run twice per page view against a 30-second budget. A newsletter save now stamps its sender on the saved article's own row, so the filter reads its answer where the save wrote it. Older saves still count for the sender whose email saved them, through the record each save already carried."
slug: "the-newsletters-filter-answers-in-one-pass"
date: "2026-12-15"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "filter by newsletter sender, newsletter filter read it later, bulk actions on newsletters, gmail newsletters readlist, select all senders, write-time denormalization, one pass query, readplace"
---

To draw one page of the Newsletters filter, Readplace read its database about 30,000 times.

Then it ran the same reads again, because the count at the top of the page asked the same question as the listing under it.

The cost surfaced on 11 December. A readlist's Filters drawer lists newsletter senders with a checkbox each and Select all above them, so a year of subscriptions is one press to select. That press took long enough to watch, and so did any [bulk action](/blog/mark-as-read-in-every-readlist?utm_source=blog-the-newsletters-filter-answers-in-one-pass&utm_medium=internal&utm_content=post-mark-as-read-in-every-readlist) on what it selected.

The filter's question is plain: which saved articles did these newsletters bring in. The data wasn't shaped to answer it. A saved article's row said nothing about the newsletters behind it, so the code went where that fact lived, into the stored copy of the inbox.

## 4 tables between a checkbox and its answer

Readplace keeps a copy of each newsletter an account receives through [Gmail](/blog/introducing-gmail-integration?utm_source=blog-the-newsletters-filter-answers-in-one-pass&utm_medium=internal&utm_content=post-introducing-gmail-integration) or a forwarding address, and [the links inside an issue become saved articles](/blog/save-newsletter-links-to-your-readlist?utm_source=blog-the-newsletters-filter-answers-in-one-pass&utm_medium=internal&utm_content=post-save-newsletter-links-to-your-readlist) on arrival. The emails sit in tables of their own, apart from the articles they saved.

The filter walked them.

For each stored email from a ticked sender it read the email itself, the links it carried, the record tying each link to its canonical article, and the saved article at the end of that chain. One read at a time, 4 tables deep. An inbox of 1,000 emails with 30 links apiece worked out to about 30,000 sequential reads, and the page ran the walk twice, once for the listing and once for the count.

Preparing a bulk action took the same road on a queue, one worker step per stored email, each link resolved to its article one by one.

Those figures are counts read off the code, not timings taken in production. The web server grants a page 30 seconds before giving up on it. The deeper problem sat in the shape of the cost, which grew with the size of the inbox, not with the size of the answer.

Unticking senders made the page shorter and the walk no shorter.

> **The save knew its sender all along. The row had nowhere to write it down.**

## The sender now rides the save

Since 15 December the row has the field.

A save that arrives through a newsletter email stamps the sender onto the saved article's row, the reader's own record of that article. The stamp is a write of its own, placed after the save. It runs even when the save itself is skipped because the article is already there: a skipped save still names a sender the row should know about. A second newsletter saving the same article adds its sender beside the first.

One rule then serves every surface: an article counts for a sender when a save from that sender's email reached it. The listing, the count and the bulk preparation all apply that rule to the same field on the same row.

## The walk is gone from every path

The listing and its count now come from one pass over the reader's saved articles, and the Bulk import and Unknown source filters now answer the same way. An article from an unticked sender drops out inside the pass, without a read of its own.

Bulk preparation pages the same index under the same rule. A worker step fills a batch of 32 targets, hands the next step its place in the index, and leaves the inbox tables closed. A job over a wide selection moves through saved articles 32 at a step, whatever the inbox has grown to.

## What an older save counts for

Articles saved before the stamp existed carry no senders on their rows. They still count, through the email record each newsletter save has carried from the start, so a readlist built over months answers the filter as before, minus the walk.

TBH, 2 edges stay open on those older rows. An article a second newsletter saved later lists under the first sender alone. One re-saved by hand after a newsletter brought it in falls off the sender's list. Neither is rewritten after the fact, and the stamp closes both for every save from 15 December on.

## The same drawer, without the wait

Nothing moved in the Filters drawer: Newsletter senders, a checkbox each, Select all, the running count of ticked ones. What changed is what a tick costs. The question now lands on rows that were handed the answer the moment each save happened.

Whatever a year of subscriptions has piled up, the senders wait in one drawer at [readplace.com](/?utm_source=blog-the-newsletters-filter-answers-in-one-pass&utm_medium=internal&utm_content=home), and ticking all of them is a selection now, not a wait.
