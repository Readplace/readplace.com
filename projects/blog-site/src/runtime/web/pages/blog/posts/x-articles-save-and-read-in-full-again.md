---
title: "X Articles save and read in full again"
description: "X stopped serving readable pages in mid-December and saves of its longform Articles failed. Readplace now reads each Article from X's own data."
excerpt: "An X Article's page became a shell of scripts. The save now reads the piece from X's own data."
tldr: "X's longform Articles stopped saving on 19 December: after X quit server-rendering its pages, a post's address answers with a shell of scripts, and the fallback browser was refused outright, so 4 daily canary runs in a row ended with nothing readable. Since 23 December Readplace recognises an Article by its share link, a post whose whole text is one t.co link, and asks the article endpoint X's own logged-out page calls. The saved copy is rebuilt from that structured answer, with headings, bold and italic, links, lists, quotes, code blocks, the images at their uploaded size, the cover and the publication date. A plain post still reads through the public oembed, and an Article X refuses to hand over fails the save instead of storing a bare link as the piece, while the card keeps the original address either way."
slug: "x-articles-save-and-read-in-full-again"
date: "2026-12-24"
author: "Fayner Brack"
keywords: "save x articles, read x articles later, x article not loading, x longform articles, save twitter articles to read later, x.com blank page, read it later app, readplace"
---

After 18 December, a post's page on x.com stopped carrying the post.

The address answers as before. What it sends is a shell of scripts, and the words turn up only after those scripts run in a browser. Fetched for reading, the way a save fetches, the page holds nothing to keep.

Plain posts don't depend on that page here. Readplace reads them [through Twitter's public oembed endpoint](/blog/save-pages-without-getting-blocked?utm_source=blog-x-articles-save-and-read-in-full-again&utm_medium=internal&utm_content=post-save-pages-without-getting-blocked), which hands back the text without the wall. The break landed on X Articles, the longform pieces that live at x.com/i/article addresses.

## Shared as a post, written as a page

An Article travels as a post. The share button hands over a status link, and the post behind it carries one thing: a t.co link leading to the article's page.

The save used to walk through that door: resolve the t.co hop, then read the piece out of the page it lands on. With the page reduced to scripts, the same walk arrived at nothing readable.

The stubborn-page fallback changed nothing. A page that answers without text [gets opened in a real browser](/blog/a-save-the-site-hung-up-on-gets-a-real-browser?utm_source=blog-x-articles-save-and-read-in-full-again&utm_medium=internal&utm_content=post-a-save-the-site-hung-up-on-gets-a-real-browser), and X refused that browser outright.

## 4 failures, 1 per day

Once a day, a canary saves a list of real URLs, each entry there because a reader's save of that kind once broke. The X Article entry failed on 19 December, and again on the 20th, the 21st and the 22nd.

The fetch the canary runs is the fetch a reader's save runs, so for those 4 days an Article saved to Readplace kept its card and its link and got no readable page behind them.

## The question the page itself asks

A logged-out visit to an Article still shows the article, so the words do reach that browser. They arrive as data. The page's own scripts call an endpoint named ArticleByTweetId and draw the piece from its answer.

Since 23 December, the save sends that same request, carrying the same public token a logged-out visit holds. The answer is the article as structure: blocks of text with their styles, the links, the image ids, the cover, and the moment of first publication.

> **The page stopped holding the article, so the save stopped asking the page.**

Readplace rebuilds the piece from that answer. Headings keep their levels, bold and italic hold, and lists, quotes and code blocks come back as what they were. Images arrive at the size the author uploaded them, not as thumbnails, and a post embedded in the Article becomes a link to that post. The saved copy reads like the page because both are drawn from the same source.

TBH, this rests on X's side of the fence: the request is the one X's own page sends today, and X can change its page's questions whenever it likes. The canary is what stands guard on that. The day the answer changes shape, the next run says so.

## Where a no is a no

An Article X declines to hand over now fails the save and says so. The cover post's own text is one bare t.co link, and storing that as if it were the piece would dress a failed save as a finished one.

The card survives either way. A link is written into the queue before any fetch starts, so even an Article that failed sits in the readlist with its original address, and the address opens.

## The share link is enough

Saving one hasn't changed on the surface. The share button's status link goes into [readplace.com](/?utm_source=blog-x-articles-save-and-read-in-full-again&utm_medium=internal&utm_content=home) like any other address, and the piece comes back formatted, instead of the shell its page now sends.
