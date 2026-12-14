### Status Panels and Stat Tiles

The readlist subscription notice reads top to bottom: an optional status chip, a sans title, one muted sentence, the evidence (a date or countdown), one full-width primary CTA, and at most one reassurance line under it. A **countdown or small statistic is a tile**: a `--muted` fill with 1px `--border`, `--radius` and 8px padding, the value first (16px/600, tabular numerals, `--foreground`) and its unit under it (14px/400, `--muted-foreground`), 8px between them. Tiles in a row share equal columns 8px apart.

The readlist subscription notice runs chip → 16 → title → 4 → sentence → 16 → evidence → 16 → CTA → 8 → reassurance line, inside 20px padding. Its CTA is a full-width primary at the M tier (40px).

The Bulk Action status page is one `--card` panel on the app canvas, 640px at most, in three sections of `20px 24px` padding split by 1px `--border` hairlines. The page's back link and sans title sit above the panel.

| Section | Reads |
|---|---|
| State | [Status chip](chips-tags-and-badges.md#chips-tags-and-badges) → 16 → the action (16px/600) → 4 → an optional muted note. The chip is neutral while a preview waits or work is in flight, with a spinning 16px `loader` only while in flight (still under reduced motion), success once finished or restored, and error after a failure |
| Applies to | A 14px/500 label → 12 → one `.chip--large` per part of the selection: readlist, extent, source and tab, then the search text and each ticked reading time and saved date |
| Outcome | 16px apart: the [progress pair](progress-and-steppers.md#progress-and-steppers) under its labels, the counter tiles, the deadline as evidence, one full-width primary CTA at the L tier, and a quiet "Refresh progress" link while work is in flight |

The bar is hidden until changes start applying, counts skipped articles as processed, and stays at 99% or less until the run reports that it finished. The four run counters (Selected, Completed, Skipped, Failed) always show: two columns on a phone and four from 601px. A removal, the only action that can be restored, adds Restorable and Restored: two columns on a phone and three from 601px. The set is fixed by the action, so the panel keeps its shape between polls. Each tile is a `<dt>`/`<dd>` pair, so a count keeps its label for assistive technology.
