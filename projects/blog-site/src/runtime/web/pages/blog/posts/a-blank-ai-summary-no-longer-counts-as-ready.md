---
title: "A blank AI summary no longer counts as ready"
description: "A summary model read 607,914 tokens and answered 10 of whitespace. Readplace stored it as a finished TL;DR. A blank answer now retries until words arrive."
excerpt: "607,914 tokens went in, 10 came out, and the 10 held no words. The pipeline filed that as done."
tldr: "A blank answer from the summary model used to be filed as a finished TL;DR. On 2026-11-11 one call read 607,914 tokens and answered 10 that trimmed to an empty string, and because the answer was valid JSON in the right shape, it passed every check written for broken answers and refusals: Readplace wrote the article as ready with an empty summary and an empty excerpt. A summary that is blank once trimmed now counts as an unusable answer. The job retries like any other model failure, is marked failed when the blanks keep coming, and is repaired by the same pass that heals summaries after a model outage. A second guard sits on the write itself, which refuses to mark any summary ready unless the summary and its excerpt both hold text, so an empty one can't be stored as finished again."
slug: "a-blank-ai-summary-no-longer-counts-as-ready"
date: "2026-12-07"
author: "Fayner Brack"
keywords: "empty ai summary, blank ai summary, llm empty response, model returned empty output, ai tldr reliability, ai summary missing, read it later ai summary, readplace"
---

On 2026-11-11, one summary call read 607,914 tokens and answered with 10 that trimmed to an empty string.

The 10 tokens were a well-formed JSON envelope with nothing inside it. The fields parsed into the shape the prompt asks for. The summary they carried was blank.

The summariser trimmed the answer and moved on to the excerpt, the one line a collapsed TL;DR shows before it's opened. The model hadn't written one, so the code derived it the usual way, by clipping the summary down.

A clip of an empty string is an empty string.

Both blanks went to the step that writes the result, and it wrote them. The article row moved to ready with an empty summary and an empty excerpt, the success event went out, and the pipeline's own ledger settled the call as a delivered summary.

No alarm fired, because every state on the row read as success.

## Right shape, no words

The summariser already had exits for bad answers. A response with no text block gets one. JSON that doesn't match the asked-for shape is logged and filed as unusable. And a model facing a page it can't summarise is told to answer with the exact sentence "Summary not available.", a sentinel the code catches and records as declined.

A blank slipped past all 3. The JSON parsed into the right shape, and the sentinel sentence was nowhere in it.

> **The code had a word for a refusal and a word for a broken answer, and no word for an empty one.**

A row like that is worse than a failed one. A failed summary is watched: a healing pass reprimes it once the model is healthy again, which is how [a summary lost to a model outage repairs itself](/blog/ai-summary-stops-when-a-page-cant-be-read?utm_source=blog-a-blank-ai-summary-no-longer-counts-as-ready&utm_medium=internal&utm_content=post-ai-summary-stops-when-a-page-cant-be-read). A blank filed as ready claims success, so no repair was coming. The empty TL;DR would have sat on the article for as long as the article stayed saved.

## Blank is an unusable answer now

The first fix sits where the answer lands. A summary that is blank once trimmed is classified as an unusable answer, the same bucket as JSON in the wrong shape. The warning that goes with it records the outcome and the token usage, and nothing from the page itself.

Unusable answers already had a retry policy, and a blank follows it now. The queue redelivers the job up to 2 more times. A blank on every receive marks the summary failed, and failed is the state the healing pass watches, so the TL;DR gets written for real once the model goes back to writing words.

The ledger closed its side too. A call that answers nothing isn't settled as a delivered summary.

## An assert at the last write

Classifying blanks correctly would have covered the case on record. It wasn't treated as enough on its own.

The transition that marks a summary ready now asserts, before it produces any effect or write, that the summary and the excerpt both hold text. A blank that gets past every upstream check in some future refactor stops at the write itself, as a thrown error in the logs rather than a row that reads done.

A test seals the path from end to end. It drives the real queue handler with a model that answers a blank on every receive. The row has to end failed, with no success event sent and the ledger left unsettled. The file is named `a-blank-summary-is-never-published.test.ts`, which is the rule in 6 words.

A Readplace TL;DR is [a few plain sentences a model writes](/blog/how-ai-tldr-actually-works?utm_source=blog-a-blank-ai-summary-no-longer-counts-as-ready&utm_medium=internal&utm_content=post-how-ai-tldr-actually-works) so a readlist can be sorted by effort. The word ready beside it comes from code, and the code now checks that the model said something before using the word.

The next link pasted into [readplace.com](/?utm_source=blog-a-blank-ai-summary-no-longer-counts-as-ready&utm_medium=internal&utm_content=home) gets the same deal: a TL;DR that shows up ready and holds words, or one that hasn't shown up yet.
