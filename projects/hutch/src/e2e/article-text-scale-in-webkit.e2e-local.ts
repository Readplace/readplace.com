import { test } from "@packages/e2e-harness";
import { articleTextScaleSpec } from "./article-text-scale-fixture";

test.use({ browserName: "webkit" });

articleTextScaleSpec("webkit");
