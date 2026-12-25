---
title: "Articles open faster before their first highlight"
description: "An article with no highlights paid for the full highlight pass and an unused database read on every render. The work now waits for the first mark."
excerpt: "Every fresh render of an unmarked article built the map for placing marks. Nothing read it."
tldr: "Until the first highlight lands on an article, there are no marks to place, and the machinery for placing them still ran whenever the page was prepared: a walk over every text node, the characters normalised, the page laid out as one searchable string, a stored snapshot read from the database, with nothing waiting on any of it. Readplace now runs that pass only for a page holding at least 1 highlight. In side-by-side runs the render of a 22,957-word page fell from 204 ms to 147 ms and a 1,726-word article from 15 ms to 9.8 ms, while 40 cached long pages held 68 to 85 MB of memory instead of 208. The first highlight picks up the deferred work once, 69 ms on that same long page, and a page already carrying marks renders as before."
slug: "articles-open-faster-before-their-first-highlight"
date: "2026-12-23"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "read it later app speed, article opens slowly, fast web reader, highlights performance, server rendering time, lazy text extraction, read it later highlights, readplace"
---

Placing a highlight takes a map: the article flattened into one long run of text, the offset of every piece known, so a mark stored as a quote can be matched to the exact characters it covers.

Readplace built that map whenever it prepared an article for serving. Marked or not.

The map is what keeps [a highlight on its passage](/blog/highlights-and-notes-stay-on-their-passage?utm_source=blog-articles-open-faster-before-their-first-highlight&utm_medium=internal&utm_content=post-highlights-and-notes-stay-on-their-passage) when the page under it changes. A mark is stored as its words and the words around them, not as a position on a screen. Finding those words again takes the page read out as plain text.

For a page holding marks, that's the price of showing them. For a page holding none, a fresh render still walked every text node, normalised the characters, computed the page text with its offsets, and read the article's stored snapshot from the database.

Then nothing read any of it.

Every article's first open happens before its first highlight. The pass that fed nothing ran at least once per article, and kept running for as long as no mark arrived.

> **The render was waiting on a map nothing was going to read.**

## The pass now waits for a mark

Since 22 December, the reader checks for stored highlights before it builds anything. A page with none is parsed, stripped of the attributes that would let a site's own mark elements pass for a reader's marks, and served. The flattening pass doesn't run, and the snapshot stays unread in its table.

The flattened text can still be had. The first request that needs it, usually the first mark being saved, computes it once from the original page and keeps it with the cached result.

What the skipped pass was costing got measured side by side, old and new builds alternating per sample, 15 samples per case, medians reported:

| Page | Before | After |
|---|---:|---:|
| 1,726 words | 15.0 ms | 9.8 ms |
| 22,957 words | 203.8 ms | 147.0 ms |

TBH, the box doing the measuring was a shared 4-core container with other work on it. The medians give the shape of the change, not production figures. They also time the render step alone, and the skipped database read wasn't timed at all.

The ocean between the reader and the server is its own cost, and [August's edge work](/blog/faster-pages-an-ocean-from-the-server?utm_source=blog-articles-open-faster-before-their-first-highlight&utm_medium=internal&utm_content=post-faster-pages-an-ocean-from-the-server) went after that one.

Memory moved the same direction.

A rendered page sits in a cache so a reload doesn't rebuild it. The cached entry used to keep the whole text map alive with it. With the map deferred, 40 kept long pages held 68 to 85 MB after garbage collection, down from 208.

## The first mark picks up the bill

Deferred work comes due somewhere.

Saving the first highlight on a freshly served page triggers the text pass at that moment: 3.5 ms added on the 1,726-word article, 69 ms on the 22,957-word page.

On the long page the trade reads plainly. A render plus an immediate first mark costs a little more than it used to. Every render that doesn't end in a mark hands back about 55 ms.

Once a mark exists, the page is prepared with the full pass again, as before.

A page that fell out of the cache before its first mark pays the old price once, not a doubled one.

## 2 reads of the history became 1

The same day's release took a second trip off the same open. An article's version history was read twice. The first read fed the history it shows. The second decided which versions the account itself added, the ones it's allowed to remove.

2 reads of a record that changes can disagree. A version landing between them could be listed by one read and handed its removal control by the other.

1 read now answers both.

The freshness check, the version list and the body now start together instead of queueing behind each other, and so do the crawl status and the summary.

## Nothing to switch on

An unmarked article already in a queue takes the shorter path the next time it's rendered fresh. So does the next page saved at [readplace.com](/?utm_source=blog-articles-open-faster-before-their-first-highlight&utm_medium=internal&utm_content=home), right up until a passage worth keeping gets its mark. Then the map earns its build.
