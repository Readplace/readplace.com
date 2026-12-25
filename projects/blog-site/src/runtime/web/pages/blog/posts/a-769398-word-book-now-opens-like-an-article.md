---
title: "A 769,398-word book now opens like an article"
description: "Opening a 769,398-word saved book used to take 11.5 seconds while the server built every chapter. The web reader now sends the book one section at a time."
excerpt: "One 769,398-word book took 11.5 seconds to open. Its first chapter now arrives alone."
tldr: "The web reader used to build a saved book in full before showing any of it, 11.5 seconds of server work for one 769,398-word save. Readplace now cuts a book-length save at its chapter headings as the content lands, answers an open with the outline and an article-sized first section, and loads the next section in the background while the last one is read. The address follows the chapter on screen, a reload returns to the same spot, Previous and Next work as plain links without JavaScript, and a highlight keeps its place across section boundaries. Saves under 100,000 words, the apps and explicit offline downloads read as before."
slug: "a-769398-word-book-now-opens-like-an-article"
date: "2026-12-20"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "read long books in the browser, epub reader online, large epub slow to open, read a book section by section, book and article reader in one queue, web reader performance, save books to read later, readplace"
---

To show the first paragraph of one saved book, the web reader used to build 19,588 of them.

The book runs to 769,398 words, longer than War and Peace. It sits in the queue as one card, [uploaded as an EPUB](/blog/drm-free-epub-books-in-the-same-reader?utm_source=blog-a-769398-word-book-now-opens-like-an-article&utm_medium=internal&utm_content=post-drm-free-epub-books-in-the-same-reader), and the reader used to serve it the way it serves a 2,000-word article: as one page, assembled in full before any of it appeared. For this book the assembling took 11.5 seconds of server work before the response could leave.

At article length the single page is the right shape. At nearly 400 times that length it's a wait with nothing to read in it.

Since 19 December, a long book opens at chapter 1 and loads the rest as it's read.

## Split where the chapters are

When a book-length save lands, a worker cuts the cleaned page at its headings and stores the pieces next to the original, with an index of byte offsets. A chapter that runs past 80,000 characters breaks early, before a paragraph. The 769,398-word book came out as 68 sections.

Opening the book reads one byte range out of that store: the first section, with the outline of the entire book above it. The first response carries 51,272 bytes of article HTML, the weight of one long article rather than 68 chapters of them.

Across 7 local opens per screen size, the median time to a rendered first paragraph was 82 ms in a desktop window and 78 ms in a phone-sized one. Those runs used a local server and in-memory storage, so a production open adds the network and the account's real storage on top. The part that holds anywhere is the shape of the work: article-sized, not book-sized.

> **A book gets read one screen at a time, so it's now served one chapter at a time.**

## The next section is there before the scroll is

Reading toward the end of a loaded section fetches the next one in the background. The request fires while the end of the text is still 2 screens below the viewport, which leaves room for a slow answer: with 900 ms of added delay on every request and a scroll speed of 1 screen per second, the new text was in place 920 pixels before it would have entered view on desktop, and 867 on a phone layout.

Earlier sections stay put. Scrolling back needs no request, the browser's own Find covers the sections already loaded, and a text selection can run across the seam between 2 of them.

A background fetch doesn't count as opening the book again.

## A reload lands where the reading stopped

The address follows the reading. As a section reaches the top of the window the URL updates to it, so a link copied mid-book opens at the chapter it was copied in, and reloading the tab comes back to the same distance into the same section. A fresh visit from the queue starts at the beginning, where the outline is.

None of this needs the script to be running. Underneath, the book is plain pages: Previous and Next are links, they keep working with JavaScript off or a request cut short, and a table-of-contents entry for a later chapter opens that chapter's page directly.

## Highlights don't notice the seams

A highlight on a book is placed against the text of the whole version, not against the section it was made in. A mark that starts at the bottom of one section and ends at the top of the next stays one mark, and saving a selection that spans loaded pages returns the view to the section where the mark starts.

The rules that keep [a highlight on its passage](/blog/highlights-and-notes-stay-on-their-passage?utm_source=blog-a-769398-word-book-now-opens-like-an-article&utm_medium=internal&utm_content=post-highlights-and-notes-stay-on-their-passage) when a page changes apply to a 68-chapter book unchanged.

## Where the line sits

The web reader looks for a prepared copy on saves of at least 100,000 words. That means books, and the occasional single page long enough to be one. Shorter saves open as before, in one piece, and so does a book whose sectioned copy isn't ready yet: the whole-page path stays as the fallback rather than a failure.

Since 21 December, a book the reader has highlighted opens by section too. Its marks are placed against the text of the whole version, so when one can't be matched to the prepared copy, that reader's open goes through the whole-book path, with the wait that comes with it.

The apps and [an explicit offline download](/blog/introducing-offline-mode?utm_source=blog-a-769398-word-book-now-opens-like-an-article&utm_medium=internal&utm_content=post-introducing-offline-mode) keep the single-document shape, since a book saved for a flight should board whole.

A 769,398-word book now opens the way a 900-word post does: one article-sized response, then more as it's read. [readplace.com](/?utm_source=blog-a-769398-word-book-now-opens-like-an-article&utm_medium=internal&utm_content=home) takes the whole book in one upload and hands it back a chapter at a time.
