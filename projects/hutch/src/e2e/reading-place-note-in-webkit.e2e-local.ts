import { test } from "@packages/e2e-harness";
import { readingPlaceNoteSpec } from "./reading-place-note-fixture";

test.use({ browserName: "webkit" });

readingPlaceNoteSpec("webkit");
