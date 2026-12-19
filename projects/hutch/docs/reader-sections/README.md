# Reading a long book in the web queue

A saved book stays one queue entry. Its first page opens with the outline for the entire book. Previous and Next work as links with or without JavaScript. A link to a heading on a later page opens that page directly.

The Chromium screenshots show the second page of a synthetic book, with both links visible. The test account has no personal highlights. The fixture uses the same section preparation and byte ranges as the web reader with local storage.

| Screen | Light | Dark |
| --- | --- | --- |
| Desktop | [View](reader-pager-desktop-light.png) | [View](reader-pager-desktop-dark.png) |
| Phone | [View](reader-pager-phone-light.png) | [View](reader-pager-phone-dark.png) |

## Scope

The web reader looks for prepared sections on saved links of at least 100,000 words. Preparation splits more than 1,000,000 bytes of cleaned HTML at headings and breaks long chapters before a paragraph after 80,000 characters. An indivisible block can exceed that target. Native views and explicit offline downloads keep the existing response size limit. Browser Find covers the open page.

The worker for canonical content changes writes the section bytes before the outline and byte offsets. Both objects live under the immutable candidate. Change the storage suffix when a change to preparation would invalidate the offsets. A missing index uses the existing whole-body processing path. The same applies to a reader with highlights because placement uses the text of the entire version.
