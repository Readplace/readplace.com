---
title: "Why I Built Readplace"
description: "I ran my own reading system on Gmail filters and DynamoDB for ten years. When Pocket and Omnivore shut down, I turned it into a product. Here's the story, and the promise I wrote into the code."
excerpt: "Stop paying and the account moves to the free plan, with every saved article still readable."
tldr: "I wrote js-cookie, a tiny JavaScript library browsers download about 22 billion times a year, and for ten years I ran my own reading on Gmail filters, DynamoDB tables, and a stack of Reddit automations. That system taught me the bottleneck was never saving. It was deciding what *not* to read. When Omnivore shut down in November 2024 and Pocket followed on July 8, 2025, the tool I needed didn't exist as a product anyone could use, so I turned my system into Readplace. It's a solo project, built in public. The part that matters most isn't a feature: if you ever stop paying, your account moves to the free plan rather than going dark. You keep reading everything you saved, you can keep saving within daily limits, and you can still export. That behaviour is a few lines of code you can read on GitHub, not a promise on a page."
slug: "why-readplace-exists"
date: "2026-07-23"
author: "Fayner Brack"
lastModified: "2026-12-25"
keywords: "Readplace founder, why I built Readplace, js-cookie, read-it-later app, Pocket alternative, Omnivore alternative, build in public, data ownership"
---

You might know me as the creator of [js-cookie](https://www.jsdelivr.com/package/npm/js-cookie), a JavaScript library that browsers download around 22 billion times a year. It's the tiniest, most consumed browser library in the world. So yes, I've been building for the web for a long time. I also read and share a lot of writing across it.

## The bottleneck was never saving

For ten years I ran my own reading on Gmail filters, DynamoDB tables, and a stack of Reddit automations. Links came in from everywhere, got filed, and waited for me. The pipeline worked, and it taught me the thing that shaped everything about Readplace: **the bottleneck was never saving. It was deciding what *not* to read.**

Saving is easy. Every app can save. What a decade of a growing readlist actually needs is help telling the four articles worth your evening from the forty you optimistically clipped. That is why every saved article in Readplace opens with the reading time and a TL;DR already there, not to replace reading, but to let you skip well.

For the curious: as of mid-2026 that reading habit adds up to around 350k Reddit karma over 11,850 submissions and 15k on Hacker News over 2,700, all inside the decade since 2016. On average I read about 40% of what I find and share 60–70% of what I read. The ratio has shifted over time, as more comes in and the curation gets sharper.

## Why it became a product

When Omnivore shut down in November 2024 and Pocket followed on July 8, 2025, I realised the tool I needed didn't exist as a product anyone could use. Both shutdowns left people scrambling for their own reading lists. I had been quietly running mine the whole time.

So I started turning my personal system into Readplace, built in Australia, one feature at a time. It's a solo project. I'm building it in public, and I'd rather be honest about what works today than promise features that don't exist yet. I'm using twenty years of engineering experience to push AI-assisted coding to its limits while keeping Readplace a place where you read the web, not the slop.

## The promise I wrote into the code

Here's the part that matters most, and it isn't a feature.

A sentence about "we'll always let you export your data" does not survive an acquisition. What survives is the code. So the behaviour is written in rather than promised: if you ever stop paying, your account moves to the **free plan, not dark**. Your readlist, your saved articles, and the reader all keep working. You keep reading everything you saved, and you can keep saving and importing within daily limits. Only the Inbox, Next read, Past reads, readlist purpose filtering and Gmail need a paid plan. And export carries no subscription gate, so you can pull a JSON list of every saved article, paying or not, within a daily limit on the free plan.

The infrastructure sits in Sydney under Australian privacy law. The codebase is [on GitHub](https://github.com/Readplace/readplace.com) and source-available, so the branch that decides what a cancelled account can still do is something you can go and read rather than take my word for.

I can't promise Readplace will outlive Pocket and Omnivore. I can promise that if it doesn't, you won't lose your reading.

<div class="blog-cta">
<p class="blog-cta__title">Read the web the way I do</p>
<p class="blog-cta__text">Save a week of articles and let the reader view and the TL;DRs decide what's worth your time. If the paid plan isn't worth it to you, do nothing. Nothing is charged and your account stays on the free plan, with daily limits on new saves and everything you saved still readable.</p>
<a class="btn btn--primary blog-cta__button" href="/signup?utm_source=blog-why-i-built&utm_medium=internal&utm_content=end-cta">Create a free account</a>
<p class="blog-cta__note">No credit card required. The plans are on the <a href="/?utm_source=blog-why-i-built&utm_medium=internal&utm_content=pricing#pricing">home page</a>.</p>
</div>
