---
title: "Saves that failed a bot check now pass it in real Chrome"
description: "Sites turned the crawler's headless browser away from 343 of 707 pages in 14 days, refusing it for what it is. Google Chrome, in a real window, goes next."
excerpt: "The heaviest fetch step failed on 343 of 707 pages in 14 days, turned away for what it is."
tldr: "Some sites refuse a fetch over what sent it rather than what it asked for, and a headless browser sits on the losing side of that test: in the 14 days to 25 December, Readplace's heaviest fetch step failed to open 343 of 707 pages. When every cheaper step leaves a page unread, the crawler now starts Google Chrome itself, in a window on a virtual display, lets the bot check run, presses Cloudflare's checkbox and reads the article behind it. On a test run Chrome opened 63 of 134 links the headless browser had just failed on. For the hardest pages one render through a residential connection remains, and it runs only when a reader opens the article, not on the save."
slug: "saves-that-failed-a-bot-check-now-pass-it-in-real-chrome"
date: "2026-12-28"
author: "Fayner Brack"
keywords: "verify you are human save article, cloudflare checkbox blocks save, read it later cloudflare, headless browser detected, datadome blocks crawler, save pages that block bots, real chrome on lambda, readplace"
---

707 pages reached the crawler's heaviest fetch step in the 14 days to 25 December. 343 of them wouldn't open.

The heaviest step was a headless browser, a Chrome built to run without a window, loading a page the way a reader's browser does, scripts included. It stood as the fetch of last resort for [a page that hangs up on the lighter clients](/blog/a-save-the-site-hung-up-on-gets-a-real-browser?utm_source=blog-saves-that-failed-a-bot-check-now-pass-it-in-real-chrome&utm_medium=internal&utm_content=post-a-save-the-site-hung-up-on-gets-a-real-browser). On those 343 it wasn't refused over anything it asked for. It was refused for what it is.

A bot check reads the visitor more than the request. [A TLS handshake can age into a tell](/blog/save-articles-from-sites-that-block-bots?utm_source=blog-saves-that-failed-a-bot-check-now-pass-it-in-real-chrome&utm_medium=internal&utm_content=post-save-articles-from-sites-that-block-bots), and a browser with no window carries tells of its own: no screen behind it, and the strings automation pulls it by left in plain view. Pages behind Cloudflare and DataDome read those marks and answered the headless browser with a checkbox it couldn't press, or with nothing at all.

28 of the runs a reader had caused ended with nothing to read.

## A real window on a virtual display

Since 26 December, when every cheaper step has left a page unread, the crawler starts Google Chrome. Not a build posing as Chrome: the desktop browser, installed from Google's own signed package, opening a window on a virtual display inside the same Lambda that runs the crawl. It loads the page, waits while the bot check runs, presses the Cloudflare checkbox when one appears, and reads the article on the other side.

> **The last browser in the ladder is now the one the check was built to let through.**

On a test run, Chrome opened 63 of the 134 links the headless browser had failed on moments earlier, 53 of them with 100 words or more of article text. The step spends computing time and nothing else, so a first crawl takes it too, not just a retry.

TBH, the other 71 stayed shut: a wall that refuses any visitor from a datacenter address refuses this one too.

Running a desktop browser inside a Lambda came with its own list of lessons, each one paid for by a failed run. The window has to be real, because some checks notice a browser running without one. A page that hands off to a mail link or a file download fires no load event, and one such page held the browser for its full 30 seconds, so a frame that stops loading is what now counts as done. Downloads are refused outright, after a page dropped a 20 MB file onto the function's disk mid-render. And Chrome isn't pinned to a version, because Google deletes old builds: 141 was already gone when this work started.

## Last in line on purpose

Chrome could sit earlier in the ladder. It stays at the end because it can read less.

Ahead of it run the fetches that pose as a browser, and [a metered unlocker](/blog/save-a-stack-overflow-question-keep-every-answer?utm_source=blog-saves-that-failed-a-bot-check-now-pass-it-in-real-chrome&utm_medium=internal&utm_content=post-save-a-stack-overflow-question-keep-every-answer), a paid pass through residential egress that solves a challenge and hands back the page. Of 36 links both the unlocker and Chrome could open, Chrome read less on 8. On one it got 271 words where the unlocker got 1,347: the preview a site serves a visitor it half-trusts, not the article. Moved up the ladder, Chrome would be trading full articles for teasers.

The ladder under it holds still. On 136 links the headless step fails on today, the new build ended with the same outcome and the same status as the old one, every time. Chrome enters only where a run was finishing empty anyway.

## The render a save can't buy

A few pages refuse all of it: the impersonated fetches, the unlocker, the headless browser, and Chrome calling from a datacenter. For those there is 1 render left, Chrome through a residential connection, billed by traffic at about $0.026 a page.

That render carries a condition, set when it was approved on 25 December: a save doesn't start it. A reader does, by opening the article in the reader view or opening a readlist page that lists it. A readlist an app loads in the background before a save doesn't count, and neither does an offline download, which fetches pages the reader may not have opened. The opening stamps its attempt on the article's record, and the render runs only while the record still names that attempt.

Measured against the same 14 days, this render would have run once.

## Queue the page behind the checkbox

"Verify you are human" is a question a headless browser flunks by existing.

The next link that answers with it can go into the queue at [readplace.com](/?utm_source=blog-saves-that-failed-a-bot-check-now-pass-it-in-real-chrome&utm_medium=internal&utm_content=home) anyway. The visitor sent after it has a window now, and a pointer resting on the checkbox.
