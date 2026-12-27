# Reading a long book in the web queue

A saved book stays one queue entry. Its first page opens with the outline for the entire book. Previous and Next work as links with or without JavaScript. A link to a heading on a later page opens that page directly.

## Manual navigation

With scripts unavailable or the next request interrupted, the pager stays usable. The Chromium screenshots show the second page of a synthetic book, with both links visible. The test account has no personal highlights. The fixture uses the same section preparation and byte ranges as the web reader with local storage.

| Screen | Light | Dark |
| --- | --- | --- |
| Desktop | [View](reader-pager-desktop-light.png) | [View](reader-pager-desktop-dark.png) |
| Phone | [View](reader-pager-phone-light.png) | [View](reader-pager-phone-dark.png) |

## Continuous reading

The web reader requests the next section as the pager comes within two screens of the viewport. Earlier sections stay in place. The browser updates the address as each section reaches the top, so copying the URL opens that section. Reloading in the same tab also restores the distance into the section. A fresh visit from the queue opens the page where the reader stopped, or else the beginning.

| Screen | Light | Dark |
| --- | --- | --- |
| Desktop | [View](reader-scroll-desktop-light.png) | [View](reader-scroll-desktop-dark.png) |
| Phone | [View](reader-scroll-phone-light.png) | [View](reader-scroll-phone-dark.png) |

The Next link supplies the URL for a background request. The server checks ownership again and returns only the prepared section and the new pager. A changed source revision or a newly added highlight leaves the original link in place. Background reads skip view tracking and preserve one-time notices. A selection can span loaded pages. Saving it returns to the section where the mark starts.

## Highlights on a prepared book

A reader with highlights gets prepared sections too. A highlight that crosses a section boundary is marked in each section it covers: only its first segment carries the highlight's id, and the note mark sits on its last segment. Opening the second section directly, the Highlights card still lists a highlight that starts in the first section, and its Jump link opens the first section at that highlight.

The screenshots seed a 30-chapter book in the local e2e server and create two highlights through the reader's own create form: one inside the first section, and one from the last line of the first section into the second.

| Screen | Marks across the boundary | Highlights card on the second section |
| --- | --- | --- |
| Desktop light | [View](highlights/boundary-desktop-light.png) | [View](highlights/rail-other-section-desktop-light.png) |
| Desktop dark | [View](highlights/boundary-desktop-dark.png) | [View](highlights/rail-other-section-desktop-dark.png) |
| Phone light | [View](highlights/boundary-phone-light.png) | [View](highlights/rail-other-section-phone-light.png) |
| Phone dark | [View](highlights/boundary-phone-dark.png) | [View](highlights/rail-other-section-phone-dark.png) |

## Verification

A local Chromium run on a 769,398-word saved book loaded all 68 sections in sequence. The initial section held 51,272 bytes of article HTML. The full initial document including the app shell was about 347 kB. The assembled text matched the sanitized source after removing whitespace, with 35 headings and 19,588 paragraphs. All 67 adjoining pairs matched the normalized text used for highlights. Each additional section was requested once. No boundary shifted the measured scroll position.

Across seven local opens per viewport, the median time to a rendered first paragraph was 82 ms at 1280 × 900 and 78 ms at 390 × 844. The measurement waited one more animation frame after the first paragraph had a visible layout box. With 900 ms of added delay on the next request and a scroll speed of one screen per second, the new text was available 920 and 867 pixels before entering the viewport respectively. These runs used in-memory storage and a local server. Production timings depend on the network, storage and reader account.

## Scope

The web reader looks for prepared sections on saved links of at least 100,000 words. Preparation splits more than 1,000,000 bytes of cleaned HTML at headings and breaks long chapters before a paragraph after 80,000 characters. An indivisible block can exceed that target. Native views and explicit offline downloads keep the existing response size limit. Browser Find covers the sections already loaded. Previously loaded sections stay in memory for scrolling back and selecting text.

The worker for canonical content changes writes the section bytes before the outline and byte offsets. Both objects live under the immutable candidate. Change the storage suffix when a change to preparation would invalidate the offsets. A missing index uses the existing whole-body processing path. A reader with highlights gets the prepared section only when the index's text was prepared from the current canonical and every highlight's stored offsets match that text; any other case uses the whole-body path.
