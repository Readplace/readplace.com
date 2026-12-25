---
title: "Saved PDFs keep their words, tables and formulas"
description: "A PDF with its own text layer is read word for word now, not OCR'd. Tables stay tables, and figures, formulas and tricky scans keep the printed page."
excerpt: "A PDF holding its own exact text used to be photographed and re-read by a recogniser anyway."
tldr: "PDFs that carry their own text are now read word for word, positions and all, instead of being photographed and run through a character recogniser. Readplace turns aligned columns back into real tables, joins hyphenated words, keeps superscripts, and reads a 2-column page in column order. A page holding a figure, a formula, a table or a doubtful scan also keeps the printed page itself, rendered as an image above its text. Scans still go through the recogniser, a page read with low confidence is retried once in the writing system its neighbouring pages agree on, and only pages that actually went through OCR are sent to the model passes that clean OCR text up."
slug: "saved-pdfs-keep-their-words-tables-and-formulas"
date: "2026-12-14"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "save pdf to read later, pdf read it later app, pdf tables, read research papers later, pdf text layer, pdf ocr accuracy, pdf layout, readplace"
---

4 numbers come with every word pulled out of a PDF that carries its own text: the left and right edges of its box, the top and the bottom. Read together, they tell a line from a column break, and a footnote mark from a stray character.

Until 14 December, none of that was read. Readplace rendered each page of a saved PDF to a picture, asked a character recogniser what the picture said, then ran 3 model passes to clean up the guesses. For a photocopied scan, that's the only road in. For a file carrying its own text, it meant recognition mistakes in words that were sitting there exact, one copy away.

The words were already in the file. The save photographed them anyway.

## Words arrive with their places

A page that holds its own text is now read straight out of the file, through Poppler's pdftotext, with the box around every word kept. The page qualifies when there is something real to read: at least 24 letters and digits, with no more than 1 broken glyph for every 10 readable characters. A page of garbled font encoding fails that test and goes to the recogniser as before. So does a bare scan, which holds no words at all.

The positions earn their keep at the edges. A word split across 2 lines with a hyphen is joined back together. A word sitting smaller and shifted off the line becomes a superscript or a subscript, so an exponent, a footnote marker or a chemical formula keeps its shape. A 2-column page is read down the first column, then down the second, not straight across the gutter.

A page read this way skips the 3 cleanup passes, and the recogniser too unless a broken glyph needs a second look. Those passes exist to repair recognition mistakes, and a copied word has none.

> **A word copied out of the file leaves nothing for a model to guess.**

## A table is found by its edges

Raw reading order is hardest on tables. A results table read straight through comes out as rows run together, each number stripped of the column that gave it meaning.

The positioned read groups words into rows by their vertical centres, and splits a row into cells wherever the gap between words runs wider than the type is tall. 3 rows in a run agreeing on the same column edges, within 5 points, become a real table in the reader: cells kept apart, columns aligned. A row that skips a column gets an empty cell to hold the grid. Anything shorter stays prose.

The text stays text, too: searchable, and [reflowing to a phone's width](/pdf-reflow?utm_source=blog-saved-pdfs-keep-their-words-tables-and-formulas&utm_medium=internal&utm_content=pdf-reflow) the way a saved article does.

## The printed page rides along

Some pages lose something in any extraction. A formula's layout is part of its meaning, and a figure has no text to pull. The recogniser itself doubts a scan it read at low confidence.

Those pages keep the printed original. A 1,800-pixel render of the page sits in the article as a figure, usually captioned with its page number, above whatever text came off it. The trigger list is concrete: a detected table, a broken glyph, a mathematical symbol in the text (∑, ∫ and ≥ are on the watch list), a picture that prints at an inch or more, a scanned page read with a confidence under 60 or fewer than 300 letters, or a scan whose layout reads like a table or an index.

The reader shows its best text, and the page as printed sits beside it for the parts text can't carry.

## A lone misread page gets one retry

Scans still go through the recogniser, which reads each page in 1 writing system, the design that took scanned reading [from gibberish to 15 tested languages](/blog/readplace-now-reads-scans-in-15-languages?utm_source=blog-saved-pdfs-keep-their-words-tables-and-formulas&utm_medium=internal&utm_content=post-readplace-now-reads-scans-in-15-languages) in August. One page can still be judged alone and judged wrong: a map, a stamp or a cover sheet can pull the detection to the wrong alphabet while the rest of the document reads fine.

The pages around it now get a vote. A page read below 60 confidence looks at its 3 neighbours on each side, and when at least 2 of them were read confidently in one script, and that script won outright, the page is read once more in it. The second read is kept only when it's clearly better: confidence up by at least 10, with at least 80% of the letters still there. A retry that comes back worse changes nothing.

## Saved as written

The PDFs worth saving for later are the ones this is for: papers, reports, specs and standards, documents whose tables and formulas are the point. [Saving PDFs to read later](/pdf-ocr?utm_source=blog-saved-pdfs-keep-their-words-tables-and-formulas&utm_medium=internal&utm_content=pdf-ocr) covers the ways in, from a pasted link to [the iPhone share sheet](/blog/save-pdf-from-iphone-share-sheet?utm_source=blog-saved-pdfs-keep-their-words-tables-and-formulas&utm_medium=internal&utm_content=post-save-pdf-from-iphone-share-sheet).

Drop a paper into [readplace.com](/?utm_source=blog-saved-pdfs-keep-their-words-tables-and-formulas&utm_medium=internal&utm_content=home) and the results table comes back a table, with the page it was printed on sitting above it.
