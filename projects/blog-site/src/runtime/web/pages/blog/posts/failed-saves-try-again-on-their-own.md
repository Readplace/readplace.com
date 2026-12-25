---
title: "Failed saves now try again on their own"
description: "A link that hit a wall used to stay a bare card for good. Readplace now looks it up again a day later, when the queue is next opened. No re-saving needed."
excerpt: "A save that failed every lookup stayed failed. Now it gets 2 more tries, a day apart."
tldr: "Saving a link whose lookup keeps failing used to end at a card reading \"Your link is saved. Readplace couldn't open it.\", with nothing left to change it: once the background retries ran out, the stored work was deleted and no part of the product asked again. Opening a readlist now picks up one of those exhausted saves on the page and retries it, as does opening that card itself, 24 hours after the save and once more 24 hours after that. A late success finishes the original save, keeping its save time and its one count against a free plan's daily saves, and a card removed in the meantime stays removed. After 2 extra tries the card rests, with the original link still on it and still openable."
slug: "failed-saves-try-again-on-their-own"
date: "2026-12-22"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "saved link failed to load, read it later couldn't open link, retry failed save, newsletter tracker link not saving, link behind bot wall, save link reliability, automatic retry saves, readplace"
---

Websites refuse for reasons that don't last. A bot wall tightens for an afternoon, or an origin goes down for the evening and is back by morning. A save made against an answer like that used to fail for good.

The card itself was in no danger. A link is written into the queue before Readplace answers Saved, which is why [the browser extension says Saved the instant it's clicked](/blog/save-a-link-and-close-the-tab?utm_source=blog-failed-saves-try-again-on-their-own&utm_medium=internal&utm_content=post-save-a-link-and-close-the-tab). The card shows up at once, and the address it holds opens from it, details or no details. What it waits on are those details: where the link really leads, the title, the page rendered for reading.

Those details are fetched in the background, with retries, and a card still pending after 24 minutes gets another push when it's read, at most once every 24 minutes.

The retries had an end, though. When the last one failed, the save was marked exhausted and the stored work behind it was deleted. From then on, no part of the product would look that link up again. Opening the card answered "Your link is saved. Readplace couldn't open it.", and it would answer the same in March.

One of the links that ended there was a newsletter click tracker from Beehiiv. A tracker is [resolved to the page it leads to](/blog/one-substack-post-one-saved-article?utm_source=blog-failed-saves-try-again-on-their-own&utm_medium=internal&utm_content=post-one-substack-post-one-saved-article) before the save settles, and this one sat behind a wall that refused every lookup. The last refusal was filed as the final word on a link whose wall might have answered the next day.

## The queue asks again

Since 22 December, coming back is the retry. Opening a readlist picks up one exhausted save on the page and runs its lookup again, and so does opening that card itself. The first retry waits until 24 hours after the save. When it fails too, a second unlocks 24 hours after the first. 2 more tries, a day apart, started by nothing more than reading.

> **Coming back to read is now what retries the save.**

The day of waiting is the point. The original retries ran close together, which is the right shape for a dropped connection and the wrong one for a wall that stays up all evening. A refusal now gets a full day to stop being true before the same question returns.

2 tabs open on the same queue start 1 lookup, not 2. The retry is claimed on the save's own record before anything runs, so the visit that lost the claim reads the queue and nothing else.

## A late yes finishes the first save

A lookup that comes back with the page doesn't start a new save. It completes the old one. The card keeps its original save time, and a link saved by hand is finished as a hand save: when it turns out to lead to an article already marked read, that article returns to unread, which is what the first attempt would have done.

Changes made in the meantime stand. A card removed while the save sat exhausted stays removed, and read marks set since then aren't overwritten.

The retry also bills nothing. On [the free plan](/blog/readplace-free-plan?utm_source=blog-failed-saves-try-again-on-their-own&utm_medium=internal&utm_content=post-readplace-free-plan), a save counts against the day it was made, and this one counted then. A success arriving a day late adds no second count.

## 2 tries, then the card rests

A retry can fail the way the first attempt did. The card still says Readplace couldn't open the link, and after the 2nd extra try no more are started. The link stays on the card and opens the original page, as it could from the first minute, and saving the same address again puts the question back by hand.

Not every broken save takes this path. A page that was fetched and wouldn't read as an article carries its own notice and its own recrawl. The retries here cover the step before that, the lookup that works out where a link even goes.

## Save it anyway

A link that answers with a wall tonight can still go into the queue tonight. The card holds it at [readplace.com](/?utm_source=blog-failed-saves-try-again-on-their-own&utm_medium=internal&utm_content=home), and tomorrow's visit asks the wall again.
