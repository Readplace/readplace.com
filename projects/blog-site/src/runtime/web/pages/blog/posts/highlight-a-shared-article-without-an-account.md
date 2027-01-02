---
title: "Highlight a shared article without an account"
description: "Retired in January 2027: 5 highlights on a shared article with no account, kept in the browser alone until signing up or logging in moved them over."
excerpt: "How 5 highlights lived in a browser with no account behind them, until January 2027."
tldr: "Retired in January 2027: highlighting on Readplace now takes an account. From November 2026, up to 5 highlights could be made on a shared article page with no account behind them. Readplace drew each mark in the browser, listed it in a Highlights card, and kept it in that browser alone. Creating an account or logging in handed the marks to the server first, because finishing either wipes the browser's stored data, and the new account started with the article saved and every mark and note on it. The 6th highlight, or a passage or note over 1,000 characters, was where the popup asked for an account."
slug: "highlight-a-shared-article-without-an-account"
date: "2026-11-18"
lastModified: "2027-01-01"
author: "Fayner Brack"
keywords: "highlight articles without an account, highlight a shared article, web highlighter no sign up, annotate an article before signing up, keep highlights after signing up, logged out highlights, read it later app with highlights, pocket alternative with highlights, readplace"
---

*Updated 1 January 2027: Readplace removed this feature. A shared article no longer shows the highlight toolbar to a signed-out visitor, and [highlights and notes](/blog/highlights-and-notes-stay-on-their-passage?utm_source=blog-highlight-a-shared-article-without-an-account&utm_medium=internal&utm_content=post-highlights-and-notes-stay-on-their-passage) need an account. The rest of this post describes the November 2026 version.*

5 highlights now fit in a browser with no account behind it.

A shared Readplace link opens [the saved copy of the article](/blog/share-a-clean-article-link?utm_source=blog-highlight-a-shared-article-without-an-account&utm_medium=internal&utm_content=post-share-a-clean-article-link), and the visitor who follows one is usually signed out. For that visitor the highlight toolbar used to stay hidden, so selecting a passage did nothing. Now the toolbar appears, and Highlight draws a mark that stays.

The first 5 are kept with no questions asked. The 6th is where the account comes up.

## The same toolbar, signed out

Select a passage and the toolbar offers Highlight and Add note, the pair signed-in readers already have. On a phone, tapping a sentence selects the whole sentence, so there are no selection handles to drag across the quote.

Each mark is also listed in a Highlights card beside the article, labelled plainly: "Kept in this browser only. Up to 5." Marks made on other shared articles sit in the same card, each with a Delete, so a spent slot can be freed without finding the page it was spent on.

## 5 marks, held by the browser alone

The marks live in the browser's own storage. The server holds no copy, and clearing the browser's site data clears them with it.

Readplace learns what they say only when their owner decides they're worth an account.

The budget is 5 across all articles, not 5 per article. A single passage or note runs to 1,000 characters.

## What the 6th mark opens

Trying for a 6th opens a small popup titled "Keep your highlights": "This browser keeps up to 5 highlights. Create a free account to keep them and add as many as you like." Under the sentence sit Create a free account, Log in, and Not now.

Not now means that. The popup closes, the 5 stay marked, and nothing nags on a timer. A passage or note past the 1,000 characters gets the same popup with one more line, saying a longer one needs an account.

## Sign-up wipes the browser, so the marks leave first

The part worth explaining is how 5 marks survive the sign-up. Finishing a sign-up or a log-in makes Readplace send `Clear-Site-Data: "storage"`, a header that tells the browser to clear what the site stored there. That guard predates this feature.

Marks that waited in the browser would not live through their own rescue.

> **So the handover runs backwards: the marks go to the server before the account exists.**

Pressing Create a free account posts the 5 to Readplace, which holds them for 24 hours behind a cookie only that browser carries, then opens the sign-up form. Once the account is made, a step titled "Keep your highlights" adds them to it and submits itself.

The article lands saved on the new account, and each mark is recreated from its quote, the exact words plus the text around them, [the way every highlight here is stored](/blog/highlights-find-their-sentence-again?utm_source=blog-highlight-a-shared-article-without-an-account&utm_medium=internal&utm_content=post-highlights-find-their-sentence-again). The character positions the browser measured are discarded rather than trusted.

The Save button on a shared page, the save form under the article and the Log in link all hand the marks over the same way before the account pages load, so saving the article doesn't cost the marks either. A handover that no sign-up follows expires: after 24 hours the server's copy can no longer be claimed, and it is deleted within a few days after that.

## Group chats already send the passage

Open a link a friend shared, select the passage worth keeping, and the toolbar is already there.

The 6th mark was when the account was worth making. Now the 1st one is, and [readplace.com](/?utm_source=blog-highlight-a-shared-article-without-an-account&utm_medium=internal&utm_content=home) is where to make it.
