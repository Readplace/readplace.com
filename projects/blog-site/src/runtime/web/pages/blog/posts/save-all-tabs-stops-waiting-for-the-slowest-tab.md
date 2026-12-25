---
title: "Save all tabs stops waiting for the slowest tab"
description: "Save all tabs used to hold every link until the slowest tab answered. The links now land at once, in window order, and each page follows as it captures."
excerpt: "Every link in the window lands the moment the button is pressed. Slow pages follow on their own."
tldr: "One unreachable tab used to decide when a whole window reached the readlist: Save all tabs captured every page before sending a single link, and on 2026-11-28 a 72-tab window waited 77 seconds on 3 PDF tabs that would not connect. Readplace now receives every link first, in the window's order, so the readlist holds all of it seconds after the click. Each page follows in the background and lands on its own link without moving it, a tab that hasn't handed over its page in 10 seconds is left to the server's crawler, and the popup counts both jobs while they run."
slug: "save-all-tabs-stops-waiting-for-the-slowest-tab"
date: "2026-12-01"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "save all tabs, save all tabs to read later, too many tabs open, close all tabs without losing them, save tabs chrome extension, save tabs firefox extension, onetab alternative, bulk save tabs, read it later extension, readplace"
---

3 PDF tabs on a host that would not connect held a 72-tab save for 77 seconds.

That was Save all tabs on 2026-11-28, and the measured hold ran between 76.7 and 78.1 seconds. By the code, the wait could have stretched to 305 seconds. The other 69 tabs were done. Their pages sat captured in the extension while the run waited on the 3 that would not start.

The hold was by design.

The old run captured every tab's page first and sent nothing until the last capture settled, so one unreachable host set the clock for the whole window.

> **The slowest tab used to set the pace for the whole window.**

## Links first, pages after

The click now sends every tab's link straight away, with no page attached, in the order the window holds them. The server records each one, and the readlist shows the whole window while the captures are still running. Firefox gives no address for a tab whose site has not started to answer, so that tab is left out.

Reading can start on the first tab's article while the fortieth is still uploading.

The pages follow on their own. Each tab's copy goes up in a later request and lands on the link that is already saved.

A link is a line of text. A page is the full rendered article with its images, and the old run priced the first at the cost of the second.

That pricing is where the 77 seconds came from.

## A late page doesn't move its link

The follow-up request carries a flag the server now understands, keepPosition. An entry with it adds a page to a link the reader already holds: the link keeps its place, its read status and where it came from, and claims no extra saves for the day. [The developers page](/developers?utm_source=blog-save-all-tabs-stops-waiting-for-the-slowest-tab&utm_medium=internal&utm_content=developers) documents the flag, so a client built on the API can file a page onto its own earlier save the same way.

Sending the page still matters. The server fetches every link-only save by itself, but the capture is the page the tab was actually showing, and a tab signed in to a site holds a view the crawler won't get.

On [the free plan](/blog/readplace-free-plan?utm_source=blog-save-all-tabs-stops-waiting-for-the-slowest-tab&utm_medium=internal&utm_content=post-readplace-free-plan), each new link spends one of the day's saves, the same as saving the tabs one by one. A page arriving later on its own link spends nothing more.

## 10 seconds per stuck tab

Each tab has 10 seconds to hand over its page. A tab that hasn't finished inside that budget is dropped from the capture run, and its page becomes the server's job, fetched the way any pasted link is fetched. The 3 PDF tabs behind the measurement would cost 10 seconds of background work today, with nothing in front of the reader, because the links went out first.

The popup counts both jobs while they run: "Sent 12 of 72 · Capturing 9". Closing it stops nothing. The run keeps going in the background, retries what failed, and raises a notification when it drains, naming up to 3 of the tabs that would not save.

## The next full window

Save all tabs sits in the popup of [the browser extension](https://readplace.com/install) for Chrome and Firefox, next to a count of the window's tabs and the keyboard shortcut the popup names. A single save from the extension [has answered at the speed of the link since August](/blog/save-a-link-and-close-the-tab?utm_source=blog-save-all-tabs-stops-waiting-for-the-slowest-tab&utm_medium=internal&utm_content=post-save-a-link-and-close-the-tab), and the whole window now follows the same rule.

A window that has collected tabs all week is saved in one press, and the list it becomes keeps the order the tabs had. The slowest tab still takes its time. It takes it alone now, in the background.
