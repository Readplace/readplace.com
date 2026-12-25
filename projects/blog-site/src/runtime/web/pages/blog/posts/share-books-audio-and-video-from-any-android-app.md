---
title: "Share books, audio and video to Readplace from Android"
description: "Android's share sheet now takes EPUB books, MP3 and M4A recordings and MP4 video. The upload runs in the background and the file lands in the readlist."
excerpt: "The one door for a book, a recording or a video was a browser tab held open at the upload page."
tldr: "An EPUB, an MP3, an M4A or an MP4 on an Android phone now shares straight to Readplace from the app holding it. The share sheet records the upload, hands it to the system and can close: the file keeps going with the phone locked, shows its progress at the top of the reading list, and on Android 14 or newer goes up again if the system stops it partway. The app refuses an empty file, a wrong type, a file over its kind's limit or a recording longer than the daily transcript allowance before sending anything. A book lands in the readlist and opens in the reader, and a recording or a video comes back as a timestamped transcript."
slug: "share-books-audio-and-video-from-any-android-app"
date: "2026-12-21"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "share epub to read it later android, android share sheet files, upload mp3 from android phone, share audio file to read later, android mp4 transcript, upload epub from phone, background file upload android, readplace"
---

Between a book, a recording or a video on an Android phone and the Readplace queue stood one door: readplace.com/upload, in a browser tab kept open while the file went up.

Android has a shorter way to move a file out of an app. The share sheet is how a mailbox hands over an attachment and a file manager hands over a download, and Readplace sat on it for links alone.

The Android app's latest update adds the files. An EPUB, an MP3, an M4A or an MP4 now shares to Readplace from whatever app is holding it.

## Share, then put the phone away

A file upload isn't a link save. A 20-minute talk recorded as a large MP4 can take most of an hour to send on a slow connection, far longer than a share sheet stays open.

So the sheet doesn't try to outlast it. It writes the upload down, hands it to the system and shows a card with the file's name and a progress bar.

Closing the sheet changes nothing. Locking the phone doesn't either: the upload keeps going as background work, with a notification carrying its progress. Android 14 and newer treat it as a transfer a person asked for and let it run to the end, and Android 7 to 13 hold it in a notice that waits up to 10 minutes for a connection to come back.

> **The sheet's job ends when the upload starts, not when it finishes.**

Each upload keeps a record on the phone, so on Android 14 and newer a run the system stops is picked up again: a file that had already arrived isn't sent twice, and one cut off partway goes up again from its start. Older versions ask for the file to be shared again. An upload whose final answer went missing isn't sent again on faith, either: the app asks the server what arrived, so a file the server already accepted isn't saved twice.

The reading list shows what the sheet started. The file's name and how much of it has gone up sit at the top, with a note when more uploads wait behind it.

A finished upload reads as saved, and a failed one shows the server's refusal in its own words, with a retry offered when it's safe to send again. The running line has no dismiss button, so a tap meant to tidy the list can't cancel an upload by accident.

Signing out stops the running uploads, clears their notifications and deletes the records, so the next account on the phone doesn't meet the last one's file names.

## Refused before the first gigabyte

The app checks a file before sending any of it. An empty file, a type the server doesn't take and a file past its kind's limit are each refused on the phone, with the limit named: 200 MB for a book, 256 MB for audio, 2 GB for video.

Recordings get one check more. Transcribing spends the account's daily transcript minutes, and the server now names the daily allowance at the first step of an upload. A recording longer than that is refused on the spot, not after the first gigabyte of it was spent on an answer that was already no.

The share sheet is scoped the same way. PDFs aside, the app registers for exactly the file types it takes, so Readplace isn't offered as a target for a file it would have to refuse.

## What each file turns into

A shared EPUB becomes a card in the readlist and opens in [the same reader as the articles](/blog/drm-free-epub-books-in-the-same-reader?utm_source=blog-share-books-audio-and-video-from-any-android-app&utm_medium=internal&utm_content=post-drm-free-epub-books-in-the-same-reader). In a web browser, a long one opens [a chapter at a time](/blog/a-769398-word-book-now-opens-like-an-article?utm_source=blog-share-books-audio-and-video-from-any-android-app&utm_medium=internal&utm_content=post-a-769398-word-book-now-opens-like-an-article).

A shared MP3, M4A or MP4 comes back as [a timestamped transcript](/blog/read-a-recording-instead-of-scrubbing-through-it?utm_source=blog-share-books-audio-and-video-from-any-android-app&utm_medium=internal&utm_content=post-read-a-recording-instead-of-scrubbing-through-it), with the recording kept on the same page, so a tap on a paragraph plays the line it transcribes. A video is read through its audio track, which draws the boundary: an MP4 with no audio in it is refused.

A PDF doesn't ride this path yet =/ It's still saved from its web address, so sharing one with no link, straight out of the Files app, used to end at "No link found to save." The sheet now asks for the PDF's web address and says where to find it: open the PDF in the browser and share it from there.

## From another app's share sheet

Readplace for Android is on [Google Play](https://play.google.com/store/apps/details?id=com.readplace.app). The next EPUB or recording another app offers to share can go straight into the queue at [readplace.com](/?utm_source=blog-share-books-audio-and-video-from-any-android-app&utm_medium=internal&utm_content=home), with the phone back in a pocket before the upload is done.
