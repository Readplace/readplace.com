---
title: "A Saved Article Should Carry Its Own Date"
description: "Readplace shows when each saved copy was captured. The Article history card in the reader gives the date and time of the fetch, in your own time zone."
excerpt: "Web pages change without dating the change, so each saved copy now shows the moment it was taken."
tldr: "Open any article in the Readplace reader and the Article history card shows when your copy was captured. The version marked Current carries the date and time Readplace fetched the page and built your reader view. The server writes that time in UTC so it reads without JavaScript, and a script rewrites it into your own time zone. On a wide screen the card sits beside the article. On a phone it sits below it. The live page can change or vanish with no note, but the copy holds at a moment you can now see, and if Readplace fetches the page again and the text has changed, the newer capture goes on top."
slug: "saved-article-shows-when-it-was-captured"
date: "2026-07-07"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "when was this article saved, read it later snapshot date, saved article timestamp, read later copy date, article archive date, when was this page captured, saved copy vs live page, read it later that keeps a dated copy, article snapshot time zone, last crawled at"
tags: ["changelog"]
banner: "I added a bookmark that shows when your copy was taken"
---

Web pages change after they go up, and they rarely date the change. A story gets corrected a day later, or a paragraph disappears, or the whole page starts returning a 404. Nothing on it says when, so the version you read last month is just gone.

A saved copy holds still while that happens. Readplace stores the article as it was the second it fetched the page, and [that copy stays put](/blog/saved-articles-outlast-the-original-page?utm_source=blog-saved-article-shows-when-it-was-captured&utm_medium=internal&utm_content=post-saved-articles-outlast-the-original-page) while the live one drifts or disappears.

**The copy always had its date underneath. The reader just never showed it.**

## What the Article history card shows

Open a saved article and look for the Article history card. It shows a date and a time, marked Current. That is the moment Readplace fetched your copy and cleaned it into the reader view.

The time is yours, not the server's. Readplace writes it once in UTC, so it reads correctly even with no script running. A small script then rewrites it into the time zone your browser reports, so the date on the card is the date where you are.

On a wide screen the card sits beside the article, the date in view. On a phone it sits below the article, clear of the text. Tap its title and it closes. Tap it again and it opens.

If Readplace ever fetches the page again, [say a first save came back empty and retried](/blog/watch-your-article-save-step-by-step?utm_source=blog-saved-article-shows-when-it-was-captured&utm_medium=internal&utm_content=post-watch-your-article-save-step-by-step), and the text comes back different, the newer time goes on top. It names the copy you are actually reading, not the first attempt at it.

## The date the live page won't give you

A snapshot without a date is just an old page you are unsure of. You can't tell if it is this morning's version or one from a year ago, and you can't tell what the original has done since.

Say you saved a news story the day it broke. A week later the site revised two of its figures, with no note on the page. Unless Readplace has fetched the page again, your copy still holds the first version, and the card shows the day it was taken. So you know which version you are reading, and roughly when it was the live one.

> **A dated snapshot is a record. An undated one is just an old page you are not sure about.**

The date is also a fact Readplace is not hiding. It tells you how fresh your copy is, in the open, instead of letting an old capture pass for current. If a piece is six months stale, the card says so, and you can save it again to pull a newer copy.

## When the copy is the one you keep

A read-it-later tool holds things you mean to come back to. Some of them you come back to a year later. By then the original may have moved or gone, and the copy on Readplace is the one you have left.

A copy you keep that long has to be one you can place in time. The card is what places it. It turns a page you are half sure about into one you can date and point to. Send a saved link to someone, or lean on it to settle a question, and the capture time rides along on it.

## Read a saved piece and check its date

The card shows up on every article you open in the Readplace reader, on the web and in the [iPhone app](/blog/read-saved-articles-in-the-iphone-app?utm_source=blog-saved-article-shows-when-it-was-captured&utm_medium=internal&utm_content=post-read-saved-articles-in-the-iphone-app). You don't switch it on. It is already there on the copies you have saved.

Open something you already saved at [readplace.com](/?utm_source=blog-saved-article-shows-when-it-was-captured&utm_medium=internal&utm_content=home), or save a fresh page with [the browser extension](https://readplace.com/install), then look at the Article history card for the day your copy was taken.

A page on the open web tells you when it was published, if it tells you anything. A copy on Readplace tells you when it became yours.
