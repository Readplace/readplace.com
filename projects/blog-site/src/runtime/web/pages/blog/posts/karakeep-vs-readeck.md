---
title: "Karakeep vs Readeck: features, cost and what breaks"
description: "Karakeep vs Readeck compared on install, memory, AI, EPUB, apps and cost, and what each one leaves you to fix when you self-host it."
excerpt: "One runs 3 containers and tags with a model. The other is a single binary that bans AI."
tldr: "Both are open-source, AGPL-3.0, self-hosted read-it-later apps. Karakeep is the heavier install, with a Chrome and a Meilisearch container beside the app, and it brings model tagging, summaries, semantic search and a paid cloud plan. Readeck is one Go binary with a documented 512 MB memory requirement, no AI by policy, and EPUB and OPDS for e-readers. Pick Karakeep for a homelab that wants a model sorting its saves. Pick Readeck for a small server, an e-reader, or a reading list no model touches."
slug: "karakeep-vs-readeck"
date: "2026-11-29"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "karakeep vs readeck, readeck vs karakeep, karakeep, readeck, self-hosted read it later, karakeep cloud, readeck epub, readeck opds"
---

Karakeep is the heavier install of the two, and it pays for the weight with model tagging, summaries, semantic search and a paid cloud plan for anyone who would rather not host it. Readeck is one Go binary that keeps AI out of the project by written policy, and it hands saved articles to an e-reader as EPUB files or through an OPDS catalogue.

Karakeep suits a homelab that wants a model sorting its saves. Readeck suits a small server, a Kobo on the nightstand, or a reading list no model touches, and the choice turns on 4 questions: how many containers the server can carry, whether a model should read the saves, whether the reading happens on an e-reader, and who runs the server.

## The short answer, row by row

| | Karakeep | Readeck |
|---|---|---|
| **Licence** | AGPL-3.0 | AGPL-3.0 |
| **Runs as** | The app, a Chrome container and a Meilisearch container, under Docker Compose | One Go binary, SQLite recommended |
| **Documented memory** | No figure | 512 MB |
| **AI** | Tagging and summaries through OpenAI or a local Ollama model, OCR, semantic search | None in Readeck itself, by policy. The official iOS app can summarise on the device |
| **E-reader export** | None in the README | EPUB of any article, OPDS catalogue |
| **Phone apps** | iOS and Android, with offline reading | Official iOS and Android apps, with offline reading |
| **Browser extensions** | Chrome, Firefox, Safari | Firefox, Chrome, Safari on macOS |
| **Hosted plan** | Karakeep Cloud, free and paid tiers | Announced for early 2026, no price shown |
| **Latest release** | [0.36.0, Dec 6, 2026](/view/github.com/karakeep-app/karakeep/releases/tag/v0.36.0) | [0.23.6, Nov 21, 2026](/view/codeberg.org/readeck/readeck/releases) |

Checked on Dec 25, 2026 against [Karakeep's README](/view/github.com/karakeep-app/karakeep), [its Docker install page](/view/docs.karakeep.com/installation/docker), [Readeck's README](/view/codeberg.org/readeck/readeck), [Readeck's documentation](/view/readeck.org/en/docs/), [its start page](/view/readeck.org/en/start), [its apps page](/view/readeck.org/en/apps) and [its extension page](/view/readeck.org/en/extension).

**Container count** splits them first. A small server that already runs other services has more room for one process than for 3 containers, one of them a browser. **Model policy** comes next, and it is the one row where the two projects disagree on principle rather than on effort. **Reading device** favours Readeck for anyone who reads on a Kobo or a PocketBook, and **who hosts it** favours Karakeep today, because its cloud plan exists and Readeck's is still an announcement.

## What it takes to keep each one running

Karakeep's [install page](/view/docs.karakeep.com/installation/docker) lists 2 requirements, Docker and Docker Compose. The compose file it ships starts the web app beside a headless Chrome container, which fetches each saved page, and a Meilisearch container, which answers search. The page gives no memory figure for that set, so the only way to size the server is to run it under a real reading list and watch.

Readeck is written in Go and runs as one process. Its README recommends SQLite "for most installations", which keeps the whole database in one file on disk. The installation requirements in [Readeck's documentation](/view/readeck.org/en/docs/) give the one number either project publishes:

"Memory : 512 MB. — It uses less than that but can peak when processing content's images."

That 512 MB is the floor Readeck states for itself. Karakeep states none.

## Should a model read the saves?

Karakeep says yes, on the owner's terms. Its [README](/view/github.com/karakeep-app/karakeep) lists automatic tagging and summaries from a language model, with OpenAI or a local model served through Ollama. It also runs OCR to pull text out of images and offers semantic search, which finds a save by meaning rather than by its exact words. A local Ollama model keeps every save on the home network, at the cost of a machine that can run one.

Readeck says no, in writing. The README's AI policy reads:

> **"AI is not welcome on this project. AI-made contributions will be ignored."**

The second sentence is about code sent to the project, and the feature list matches the first: no tagging, summary or search feature in it uses a model. The exception is outside the server: the official iOS app can summarise an article with Apple's on-device model, and a setting turns that off. For a reader who wants nothing on the reading list touched by a model, that policy is the reason to choose it. Karakeep's model features are part of the app, whether or not a given install turns them on.

## Reading the saves after the tab is gone

Readeck builds for the e-reader. Any article exports as an EPUB file, and an e-reader that speaks OPDS can open Readeck's catalogue and collections directly, with no file copied by hand. Highlights and annotations sit on each bookmark, and dedicated phone apps sync the collection.

Karakeep builds for the archive. It keeps the readable text of each page, and a full copy through monolith once the owner turns that on, so the save survives the original going offline, and it can store a video with yt-dlp. Its iOS and Android apps read saves offline, and it stores highlights. The README names no EPUB export or OPDS feed.

## What breaks, from the projects' own trackers

The failures below are the documented ones, each with its source. Neither list is complete.

**Karakeep's Chrome image moved.** The [0.33.2 release notes](/view/github.com/karakeep-app/karakeep/releases/tag/v0.33.2), from Aug 11, 2026, say the project is "migrating to a custom karakeep chrome container" now "that the old alpine-chrome is no longer fetch-able". A compose file written before that release names the old image, and it has to be edited before a fresh pull works.

**Karakeep's Chrome once ate the CPU.** An issue titled ["Chrome at 85% CPU"](/view/github.com/karakeep-app/karakeep/issues/960) was opened on Feb 2, 2025 and closed as completed the same day. It is a closed report from an older image, not a standing problem, but it shows which container to look at first when the server slows down.

**Readeck does not save PDFs.** The request ["Save PDF files"](/view/codeberg.org/readeck/readeck/issues/24) was opened on Sep 5, 2023, carries the Feature label, and was still open on Nov 29, 2026. A link to a paper or a report lands as a bookmark without its document.

Both leave the same 2 jobs to the person who installed them. Karakeep shipped 0.35.0 on Nov 15 and Readeck shipped 0.23.6 on Nov 21, and each release is the owner's to read and apply. The database and any stored archives are the owner's to back up, on a schedule nobody else checks.

## What each costs

Self-hosted, both cost nothing but the server. Karakeep's self-hosted plan is free with unlimited bookmarks.

Karakeep Cloud has 2 personal tiers. Free is $0 for 10 bookmarks and 20MB of storage. Pro is $4 per month or $40 a year for 50,000 bookmarks and 50GB of storage. Both include AI tagging and full-text search. Checked on Dec 25, 2026 on [Karakeep's pricing page](/view/karakeep.com/pricing), which holds the current figures.

Readeck has no hosted plan to buy. Its [start page](/view/readeck.org/en/start) carries a "Hosted service coming in 2026" heading and says "In early 2026, Readeck will launch its hosted service", with a newsletter sign-up and no price. On Nov 29, 2026 the page still read that way, so as far as the project's own site shows, the service has not launched.

## Moving in from Pocket or Omnivore

Karakeep's README lists importers for browsers, Pocket, Omnivore, Linkwarden, Instapaper, Readwise Reader, Matter, mymind, OneTab, Tab Session Manager, Instagram Saved and TikTok Favorites, and it can keep browser bookmarks in sync through floccus.

Readeck's [import API documentation](/view/codeberg.org/readeck/readeck/src/branch/main/docs/api/bookmarks/routes-import.yaml) names 9 sources: a browser's bookmarks export, CSV, GoodLinks, Linkwarden, Pinboard, Pocket, Readwise, wallabag and a text file with one URL per line.

A Pocket export goes into either. An Omnivore export goes into Karakeep only. Neither lists the other as a source, so a move between the 2 runs through a browser bookmarks file, which each can export and import.

## A hosted option from this page's publisher

Readplace publishes this page. It runs only as a hosted service, writes an AI summary for each save, and has a free plan whose new saves have daily limits ([what the free plan covers](/blog/readplace-free-plan)). That makes it the wrong pick for anyone who wants the database on their own server or a reading list with no model in it, and Readeck fits that reader better.

[The longer comparison](/blog/readplace-vs-karakeep-hosted-vs-self-hosted-read-it-later) sets Karakeep and Readeck beside wallabag, and sets Karakeep beside Readplace on hosting, trust and upkeep.
