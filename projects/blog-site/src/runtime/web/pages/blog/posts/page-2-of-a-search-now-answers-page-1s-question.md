---
title: "Page 2 of a search now answers page 1's question"
description: "A filter like saved this week drifts with the clock, so paging a search could skip or repeat a row. Each page of a result is now measured from one instant."
excerpt: "A date filter drifts while its result is paged. Every page of a search now shares one clock reading."
tldr: "Paging a search for articles saved this week races the clock: measured fresh on every page, the 7-day edge moves between page 1 and page 2, and a row near the boundary can drop out of the answer unseen or turn up twice. The find-articles search on Readplace's hypermedia API now stamps a dated result with the request time, floored to the minute, and the previous, next and numbered page links carry that instant, so every page measures its windows from the same moment. Switching tab or sort, clearing the search or acting on a row starts a fresh question from now, a kept link to a page past the end lands on the last page of matches, and result pages revalidate by ETag instead of being held for an hour."
slug: "page-2-of-a-search-now-answers-page-1s-question"
date: "2026-12-17"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "stable pagination, search results skip items when paging, date filter pagination, paginate filtered results, read it later api, hypermedia api pagination, siren api, readplace api, readplace"
---

When does an article stop counting as saved this week? 7 days after the save, to the second, and the second belongs to whoever asks.

Every saved-date filter on a readlist search is built that way. Today reaches back 24 hours from the request, week 7 days, month 30, and older is the rest. None of them is a fixed range. The clock is part of the question.

One page of results hides the movement. The trouble starts at page 2.

## The window moves between the pages

Pages are separate requests, and minutes can pass between them while the first one is read. Measured fresh on each request, the week window has moved by the time page 2 is asked, its far edge swept forward by however long page 1 stayed open. An article saved 6 days, 23 hours and 58 minutes ago was inside the filter when page 1 was drawn, and outside it 3 minutes later.

In a result sorted oldest first, the leaver sat at the top, and the empty seat closes. Each row the sort placed after the leaver moves up one, while the page boundaries stay where they were. A row that was waiting at the top of page 2 can slide onto the tail of page 1, a page already read, and page 2 then opens one row late.

Older, the filter for saves past their 30th day, drifts the other way, and it does so under the default sort, newest first. Time adds members to it, each new entrant pushes the rows under it down, and a page can repeat the row the page before it ended on.

Either way, the total the result opened with stops agreeing with the pages under it.

> **A filter measured from now is a different question on every page.**

## One instant, carried in the links

Since 15 December, the find-articles search Readplace serves over its API stops re-measuring. A result filtered by saved date stamps the moment of the request, floored to the minute, and writes that stamp into every link it renders: previous, next, the numbered pages and the page's own address all carry `at`, an instant in plain ISO form. A page reached through those links measures its windows from the stamp rather than from its own arrival time.

The question is asked once. The pages are answers to that one asking.

Bulk actions have held this line for a while. A confirmed selection runs as a job measured from the moment the job was created, which is how [marking read in every readlist](/blog/mark-as-read-in-every-readlist?utm_source=blog-page-2-of-a-search-now-answers-page-1s-question&utm_medium=internal&utm_content=post-mark-as-read-in-every-readlist) acts on what its preview showed. The search's pages now keep time the same way.

The stamp is dropped on purpose at every exit. Switching tab or sort, clearing the search, moving to another readlist and acting on a row each leave `at` out, so the next question starts from a fresh now. A stamp from the future, or one that doesn't parse, is ignored the same way. An old instant lives only as long as the result it belongs to.

The floor to the minute serves the cache. A result page answers with an ETag and an instruction not to reuse it unchecked, so a client coming back asks whether its copy still holds instead of fetching the rows again. 2 searches in the same minute carry the same stamp and name the same address, which is what makes that check land. In the iOS and Android apps, a plain listing with no search applied keeps its hour of reuse.

## The edges kept their contract

A pinned result can still shrink. Marking rows read or deleting them removes rows from the result being paged, so a numbered link kept from before the action can point past the end. That link now answers with a redirect to the last page of matches, search, filters and stamp kept, or lands on page 1 saying nothing matches when the result has emptied. A list without a search still answers an empty page as a page, because the public API contract pins that shape.

Acting on a row keeps the reader's place, not the instant. Marking one article read from a search returns the landing to the same search and filters, re-measured from now, the right reading once the action changed what's there.

A cleared search is an ordinary list again, down to its address. The find=articles marker rides the URL only while a search or filter is applied, and each readlist entry in a result also names its plain address, so a client can leave a search without editing a URL by hand.

TBH, the website's filter drawer hasn't taken the stamp yet: a browser paging saved this week still measures each page from its own clock. The pinning lives where software reads.

## One request, written out

The [developers page](/developers?utm_source=blog-page-2-of-a-search-now-answers-page-1s-question&utm_medium=internal&utm_content=developers) now walks a find-articles request end to end: a search term, a reading-time bucket and a saved-date window, with the answer trimmed to its total, its clear link, one row, and the self and next links with the stamp aboard. A test sends that exact request at the real route, so the printed answer stays the served one.

The filters themselves reached readers in October, when [the readlist learned to take half a memory as input](/blog/find-a-saved-article-the-way-you-remember-it?utm_source=blog-page-2-of-a-search-now-answers-page-1s-question&utm_medium=internal&utm_content=post-find-a-saved-article-the-way-you-remember-it). What shipped now is the same search served to software: the API the iOS and Android apps read their readlists through, open to [anything built on it](/blog/build-on-the-readplace-api?utm_source=blog-page-2-of-a-search-now-answers-page-1s-question&utm_medium=internal&utm_content=post-build-on-the-readplace-api), with the clock pinned per result.

Anything already saved at [readplace.com](/?utm_source=blog-page-2-of-a-search-now-answers-page-1s-question&utm_medium=internal&utm_content=home) can be asked for this way, a week of saves at a time, with every page of the answer agreeing on what a week is.
