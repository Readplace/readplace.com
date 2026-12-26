import { defineSurface } from "../../define-surface";
import { enUS } from "./en-US";

export const hutchStored = defineSurface({
	purpose: "Sentences written to storage at the storage locale and read back later: Gmail discovery failure messages, Gmail filter failure details, article host stubs, audio and book failure notices, the starter readlist label and the default name of an upload that has none",
	defaultMessages: enUS,
	otherLocales: { "en-AU": {} },
});
