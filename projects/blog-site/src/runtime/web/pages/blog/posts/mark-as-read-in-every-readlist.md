---
title: "Mark articles read in every readlist at once"
description: "The bulk Mark as read touched only the \"All\" readlist, so filed copies stayed unread. A new bulk action settles every copy of an article in one job."
excerpt: "Clearing read articles in bulk now reaches every readlist that holds them, not just \"All\"."
tldr: "One new entry in the To Read tab's Bulk Action panel, Mark as read in every readlist, marks each selected article read in the \"All\" readlist and in every readlist it was filed into. Readplace offered only the narrower sweep there before, which touches the \"All\" copy alone, so a backlog cleared in bulk kept counting as unread inside the other lists holding it. The panel previews the selection with a count and a confirm-by time, then reports Completed and Skipped once the job finishes. An article whose read state changed between preview and confirm is skipped rather than overwritten, a run that stops partway counts its unfinished articles and offers one retry, and the whole flow works without JavaScript."
slug: "mark-as-read-in-every-readlist"
date: "2026-12-12"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "mark as read in every readlist, bulk mark as read, read status across readlists, reading list read state, clear reading backlog, bulk actions read it later, mark all as read, readplace"
---

Each readlist holds its own copy of an article, and each copy holds its own read mark. Filing one save into Weekend and Work gives it 3 entries: the one in the ["All" readlist](/blog/sort-your-reading-into-15-readlists?utm_source=blog-mark-as-read-in-every-readlist&utm_medium=internal&utm_content=post-sort-your-reading-into-15-readlists), and one in each list it joined.

Marked from its card, an article keeps those entries in step: a small confirmation names every readlist the change will reach, and the marks move together.

Marked in bulk, it didn't. The Bulk Action panel's mark touched the "All" copy and stopped, so a backlog cleared in one sweep went on counting as unread inside the lists it was filed into.

Since 10 December the panel carries a second entry, Mark as read in every readlist. It does what the card does: one job, every copy.

> **Marking read in bulk now means the same thing as marking read one card at a time.**

## The wider mark sits beside the narrower one

The panel opens from the To Read tab once a filter is on: Select articles, then Preview an action. The menu names where each mark lands. Mark as read in "All" is the narrower sweep, still the right tool for tidying the big list while a project list keeps its own unread count. Mark as read in every readlist is the new one.

The selection takes the filters as they stand. This page acts on the cards in view, and All matching articles takes each article the current source, sender and date choices select, across every page of them.

## A preview holds the job until it's confirmed

Nothing moves at the first press. The panel answers with a preview: the action it's about to run, a Selected count, and a confirm-by time. The job runs when Confirm is pressed, and a preview left past its time expires instead of running stale.

While it runs, the page reads Applying changes, then Finished, with a count of Completed and a count of Skipped. Without JavaScript the same page offers Refresh progress, and the round trip lands on the same states.

## Skipped and unfinished mean what they say

An article whose read state changed between the preview and the confirm is skipped, counted, and left as it was. The job marks what it previewed and nothing else.

Each article settles as one write covering all of its copies, so the entries move together or stay together.

A run that stops partway doesn't hide the remainder. The page counts it under Unfinished articles and offers Retry unfinished work, one press that picks the job up where it stopped.

## The marks stay yours

The stored page is shared. Readers who save the same address read one copy, which is [how a second save finds the first](/blog/one-substack-post-one-saved-article?utm_source=blog-mark-as-read-in-every-readlist&utm_medium=internal&utm_content=post-one-substack-post-one-saved-article). The read marks on that page are not shared: clearing a backlog settles your readlists and moves nobody else's.

The action sits on the To Read tab alone. The Read tab holds articles this readlist already counts as read.

A backlog cleared at [readplace.com](/?utm_source=blog-mark-as-read-in-every-readlist&utm_medium=internal&utm_content=home) stays cleared now, whichever readlist opens next.
