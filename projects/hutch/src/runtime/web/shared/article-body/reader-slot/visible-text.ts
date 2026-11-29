const INVISIBLE = /[\u034F\u00AD\u200B-\u200D\u2007\u2060\uFEFF]/gu;

export const MEDIA_SELECTOR = "img, hr, iframe, video, audio, svg, math";

export function visibleText(text: string): string {
	return text.replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
}
