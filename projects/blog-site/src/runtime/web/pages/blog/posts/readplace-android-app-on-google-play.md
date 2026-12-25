---
title: "Readplace for Android Is on Google Play"
description: "The Readplace Android app is on Google Play for Android 10 and later. Share a page or an online PDF from any Android browser and it saves to your readlist in the background, then opens in the app with its TL;DR, on the same account as the laptop."
excerpt: "\"There is no Android app\" came off the comparison pages this week. It's on Google Play now."
tldr: "Android phones now save to Readplace from the share sheet. The app is on Google Play for Android 10 and later: share a page or an online PDF from any browser on the phone, the save runs in the background, and the saved copy opens in the app's reader with its TL;DR, on the same account as the laptop and the browser extension. When a site blocks the crawler, the app can copy the page from the phone instead. At launch, Offline Mode hadn't reached Android, so reading in the app needed a connection."
slug: "readplace-android-app-on-google-play"
date: "2026-11-11"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "android read it later app, readplace android app, save articles from android share sheet, google play read it later, pocket alternative android, save pdf from android share sheet, android save for later, read it later app google play"
---

"There is still no Android app and no offline reading."

In July, [the iPhone launch post](/blog/readplace-iphone-app-on-the-app-store?utm_source=blog-readplace-android-app-on-google-play&utm_medium=internal&utm_content=post-readplace-iphone-app-on-the-app-store) carried that sentence under its title. The comparison pages said the first half with less ceremony, in the rows that conceded mobile to Readwise Reader and Instapaper: there is no Android app.

October closed the offline half, when [Offline Mode](/blog/introducing-offline-mode?utm_source=blog-readplace-android-app-on-google-play&utm_medium=internal&utm_content=post-introducing-offline-mode) reached the web and the iPhone.

The Android half closes this week.

Readplace for Android is on [Google Play](https://play.google.com/store/apps/details?id=com.readplace.app), for Android 10 and later.

## The share sheet does the saving

The app plugs into the sheet the phone already uses to send a link to a friend. Open an article in Chrome, Firefox or whichever browser the phone runs, tap Share, pick Readplace. The link lands in [the readlist](/queue?utm_source=blog-readplace-android-app-on-google-play&utm_medium=internal&utm_content=readlist) and the page renders in the background, so the browser stays on the page it was on.

There's nothing to paste. The first share asks once which readlists shared saves go to, if there's more than the main one, and after that there's nothing to confirm.

The sheet closes on its own, and the article's waiting at the top of the list the next time the app opens.

Android orders that sheet by whatever gets shared to most, so a fresh install starts at the back. A long press on the Readplace icon pins it to the front, once, and it stays there.

## PDFs go through the same sheet

A PDF open in the browser shares the way a page does. The browser shares its link, and the paper arrives as its own save.

The save needs that link. A PDF shared from the files app carries none, so the sheet can't save it and says so.

Scans count too.

[Readplace reads scanned pages in 15 languages](/blog/readplace-now-reads-scans-in-15-languages?utm_source=blog-readplace-android-app-on-google-play&utm_medium=internal&utm_content=post-readplace-now-reads-scans-in-15-languages), so a photographed contract comes back as text with a summary rather than as pictures.

The link saves straight away, and the app sends the paper itself the next time it opens.

## The saved copy opens with its TL;DR

Tapping an article opens the copy Readplace saved, not the live site. The TL;DR sits on top, so whether a piece deserves its 20 minutes is settled before the 20 minutes start.

Signing in happens once, inside the app. The account is the one the laptop and the browser extension already use, so a page saved at the bus stop is on the laptop's list at the desk, with [no sync product in between](/blog/sync-across-your-devices-comes-with-the-plan?utm_source=blog-readplace-android-app-on-google-play&utm_medium=internal&utm_content=post-sync-across-your-devices-comes-with-the-plan).

Under the surface it's a port of the iPhone app, and both clients talk to the server through the API the browser extension already uses. Like the rest of Readplace, its code is source-available on GitHub.

## A blocked site still saves from the phone

Some sites answer Readplace's crawler with a block page instead of the article. [The crawler has its own ways around that](/blog/save-articles-from-sites-that-block-bots?utm_source=blog-readplace-android-app-on-google-play&utm_medium=internal&utm_content=post-save-articles-from-sites-that-block-bots), and the app adds one more: open a save that came back blocked, and the reader offers to fetch the page from the phone itself and upload that copy.

> **What a site refuses to a server, it usually serves to a phone.**

A block aimed at data-centre traffic has little to say about a phone on its home network. The saved article then holds what the phone saw, which was the point of saving it.

## Missing on Android at launch

Offline Mode is the part of July's sentence that hadn't made it here at launch. The web kept unread articles in the browser and the iPhone app kept them on disk, and the Android app did neither, so reading in it needed a connection.

The rest it asks for is small: Android 10 or later, and a Readplace account to sign into.

## From Google Play to the readlist

The listing is on [Google Play](https://play.google.com/store/apps/details?id=com.readplace.app), and the install is the ordinary Play kind.

Sign in, pin the icon behind the share sheet's long press, and the tab that's been open in the phone's browser for 3 days finally has somewhere to go.

An account that doesn't exist yet starts at [readplace.com](/?utm_source=blog-readplace-android-app-on-google-play&utm_medium=internal&utm_content=home).
