---
title: "Most of a Newsletter Isn't the Article"
description: "Give each newsletter its own Readplace address and the article links inside it land in your readlist, crawled and summarized. The unsubscribe footers, ads, and menus get dropped, so only the few links worth reading survive, and you can switch off any one address without unsubscribing."
excerpt: "Of 14 links in one newsletter issue, 3 were articles and the rest was packaging."
tldr: "A newsletter issue arrives as one email, but only a few of its links are the articles you subscribed for. The rest is packaging: an unsubscribe line, a \"view in browser\" link, sponsor slots, a jobs board, section menus. Sorting that has always been yours to do by hand, until now. Readplace now gives each newsletter its own forwarding address, shaped like tldr-a7b2c9@read.place, that you name after the source and point the newsletter at. When an issue lands, it pulls out the links, sets aside the ones that would unsubscribe or confirm on your behalf, and runs a pass that keeps only the articles. Those save to your readlist like any other link, crawled and summarized, while the packaging is dropped. Each address is disposable, so a list that gets sold or noisy is one switch to cut off, and your real inbox is never in the loop. You can hold up to 25, one per newsletter."
slug: "save-newsletter-links-to-your-readlist"
date: "2026-07-20"
lastModified: "2027-01-01"
author: "Fayner Brack"
keywords: "save newsletter links to read later, read newsletters later, newsletter reading list, email newsletter to read it later, newsletter inbox reader, forward newsletters to read later, dedicated email for newsletters, newsletter read it later app, save links from newsletters, cut a newsletter without unsubscribing"
tags: ["changelog"]
banner: "I made newsletters drop their links straight into your readlist"
---

As of this week, tldr-a7b2c9@read.place is where I send one newsletter. Not my inbox and not a folder, just an address that belongs to TLDR and nothing else.

I wrote about [newsletter overload](/blog/newsletter-overload?utm_source=blog-save-newsletter-links-to-your-readlist&utm_medium=internal&utm_content=post-newsletter-overload) a few months back and said I was building the fix. The plan then was a Gmail connection: hand Readplace your inbox, let it read your issues, pull the links out. What shipped doesn't reach into your inbox at all. Each newsletter gets an address of its own, and the issues come straight to Readplace instead of through your mail.

The address earns its place because a newsletter is mostly not the thing I subscribed for.

I've been running my own subscriptions through it while I built it. Yesterday's issue carried 14 links. 3 of them were articles. The other 11 were packaging: an unsubscribe line, a "view in browser" link, a couple of sponsor slots, a jobs board, and a run of section anchors that jump around inside the same email.

Sorting that by hand is a small tax you pay every morning. Open the issue, find the 2 or 3 links worth reading, skip past the packaging, and either read them now or leave a tab open as a promise you might not keep.

Run that across 10 subscriptions and the sorting is most of the work.

> **A newsletter arrives as one email, but it reads like a folder someone else filled: a few articles inside a pile of packaging.**

## An address you hand one newsletter

In Readplace you make an address for each newsletter you follow. You name it after the source, so TLDR turns into something like tldr-a7b2c9@read.place, and the 6 random characters on the end keep it yours. Under What to save, pick "The articles it links to", because a new address starts on the issue itself. Then you point the newsletter at it, either by subscribing with the address or forwarding the issues you already get.

That's the whole setup. Nothing to install, no account to connect, no inbox to grant anyone access to.

Each one stands alone. You can hold up to 25, one per newsletter, and a source only ever sees the address you handed it.

## What survives the sort

When an issue arrives, Readplace pulls the links out and sorts them. A link that would unsubscribe or confirm gets set aside first. Then a pass reads what is left and labels each link an article, an ad, a menu, a subscription page, or noise.

Only the articles come through.

They don't stop at a preview. Each one saves to your readlist the same way a link you paste in yourself would, crawled for a clean copy and given an AI summary. By the time you look, the 3 articles from a 14-link issue are in your readlist, ready to read, and the other 11 links are gone.

```rp-figure
kind: walk
title: What a link has to get past before it reaches your readlist
note: Yesterday's issue carried 14 links, and 3 of them were articles.
toggle: This stage refuses the link
step: The address you gave one newsletter | An issue arrives at an address like tldr-a7b2c9@read.place, which belongs to that newsletter and nothing else. | You switch off the single address you gave that source, and the other 24 keep working.
step: The unsubscribe and confirm check | A link that would unsubscribe or confirm gets set aside first, before the pass reads what is left. | The link is marked done with no request ever sent to it, so nothing is unsubscribed or confirmed on your behalf.
step: The article pass | A pass labels each link an article, an ad, a menu, a subscription page, or noise, and only the articles come through — saved to your readlist the way a link you paste in yourself would be, crawled for a clean copy and given an AI summary. | The link is dropped with the packaging and gone from your readlist, like the other 11 links in that issue, though it still waits on the issue's Skipped tab, where you can save it by hand.
```

> **You subscribed for the articles, and the articles are what reach your readlist.**

They also show as cards under the newsletter itself, so you can see what a source has been sending. A link the pass set aside waits on the issue's Skipped tab, where you can save it by hand.

## The links it will not open

A link in an email is not always a page. Some of them act. Follow an unsubscribe link and you're unsubscribed. Follow a confirm link and you've confirmed something. A tool that fetched every link in your mail to find out what it was would do both for you, without meaning to.

So Readplace doesn't fetch those. An unsubscribe or confirm link is recognised for what it is and marked done, with no request ever sent to it. Only a link that reads like an article gets opened, and opening it saves a copy rather than setting anything off.

That line matters more than it looks. The cost of crossing it isn't a weak summary. It's a subscription cancelled, or a signup confirmed, by a machine reading your mail.

## Disposable on purpose

Each newsletter gets its own address, rather than one shared one, because lists leak. A newsletter changes hands, gets sold, or starts arriving twice a week when it used to come once.

When one does, you switch off the single address you gave it and the other 24 keep working. You never handed over your real inbox, so there is nothing to take back.

Naming each address after its source earns its keep here too. When mail turns up at an address you only ever gave to one newsletter, you know exactly who let it out.

## Point a newsletter at it

It's live now, so you can set the first one up today. Pick the newsletter you open the least and trust the most, the one whose links you keep meaning to get to. Make an address for it, subscribe with that address, and let the next issue sort itself into your readlist while the sponsor blocks and the unsubscribe footer stay behind.

Start at [readplace.com](/?utm_source=blog-save-newsletter-links-to-your-readlist&utm_medium=internal&utm_content=home) to set up the first address, or bring an issue you already have by forwarding it in. The next newsletter you read can be 3 links waiting in a readlist instead of 14 sitting in an email.

[The newsletter page](/save-newsletter-links?utm_source=blog-save-newsletter-links-to-your-readlist&utm_medium=internal&utm_content=save-newsletter-links) lists what the address does and doesn't do.
