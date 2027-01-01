import { test } from "@packages/e2e-harness";
import { readingPlaceOpenSpec } from "./reading-place-open-fixture";

test.use({ browserName: "webkit" });

readingPlaceOpenSpec("webkit");
