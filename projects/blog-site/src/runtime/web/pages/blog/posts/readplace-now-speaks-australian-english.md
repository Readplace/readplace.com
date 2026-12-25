---
title: "Readplace now speaks Australian English"
description: "A Language row on the Account page switches Readplace's pages and emails into Australian English, and a browser set to en-AU gets it without asking."
excerpt: "The footer said Made in Australia. The spelling above it finally agrees."
tldr: "Australian spelling is now a choice in Readplace. A Language row on the Account page switches the pages and emails between United States (en-US) and Australia (en-AU) English, ?locale=en-AU on any address does the same for a signed-out visitor, and a browser that already asks for Australian English in its Accept-Language header is answered in it with nothing set at all. The choice lives on the account once signed in, so each device follows it, and a choice made before signing up carries into the new account. Saved articles keep their authors' spelling, and prices stay in US dollars in both."
slug: "readplace-now-speaks-australian-english"
date: "2026-12-13"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "australian english app, read it later app australia, change app language, en-au, authorise or authorize, australian spelling, accept-language, readplace"
---

Authorise and authorize are the same word in 2 spellings. Until 13 December, Readplace had only the second: buttons, labels and emails spelled the American way for each reader, under a footer reading Made in Australia.

Both spellings live in the product now.

A Language row on the Account page switches Readplace between United States (en-US) and Australia (en-AU) English, and the Australian pages write authorise, organise and recognise with the letters Australians are taught.

## The browser was already asking

Each request a browser sends carries a ranked list of the languages its reader prefers, the Accept-Language header. A browser set up in Australia has been naming en-AU there on every visit, and the answer came back en-US regardless.

The header is read now.

A signed-out visitor whose browser asks for Australian English gets it without choosing anything, and the page names the English it chose in its markup.

## One choice, stored on the account

The deliberate switch sits on the Account page, in a row labelled Language and spelling. Picking Australia (en-AU) applies as the choice is made, and without JavaScript the row grows an Apply button that does the same work.

Signed in, the choice is written to the account rather than the browser, so a phone and a laptop on the same account change together.

Signed out, it lives in a cookie, and the cookie has a second job: it survives signing up. Pick the spelling before the account exists, and the account arrives already set to it.

Emails follow the account too. The note sent when Readplace [recognises a newsletter in Gmail](/blog/introducing-gmail-integration?utm_source=blog-readplace-now-speaks-australian-english&utm_medium=internal&utm_content=post-introducing-gmail-integration) spells recognises for an Australian reader and recognizes for an American one.

There's a door that needs no account. For a signed-out visitor, any Readplace address takes ?locale=en-AU, shows the page in that spelling and stores the choice in the cookie, so one link can hand someone the product in their own spelling.

## A test guards the letters

en-AU doesn't fork the copy. It inherits the en-US sentences and overrides the ones whose letters differ, so every sentence without a spelling difference is the en-US sentence itself, and only the overrides can fall out of step.

The overrides are patrolled. A test reads each Australian sentence a reader can see and fails the build on any US spelling left in it: color, center, gray, canceled, catalog, license, judgment, and the whole -ize family.

> **An Australian sentence with American letters fails the build before it reaches a reader.**

Copy added next month takes the same test on the way in. The word list does the remembering.

## The parts that don't switch

Saved articles. The reader shows a page the way its author wrote it, so a New Yorker piece keeps color and a Guardian piece keeps colour, whichever English the account is set to.

The long prose pages, help, terms and this blog, are written once rather than per language, and prices stay in US dollars in both spellings.

The Android and iPhone apps carry the Australian strings and follow the phone's language setting. TBH, the browser extension hasn't learned the difference yet: its popup stays en-US for now.

## Account, then Language

For a signed-in reader the switch is one visit to the Account page: the Language row, then Australia (en-AU). A visitor without an account can put ?locale=en-AU on the end of any page at [readplace.com](/?utm_source=blog-readplace-now-speaks-australian-english&utm_medium=internal&utm_content=home) and keep that spelling through signup and past it.

The footer was telling the truth the whole time. The pages above it now agree.
