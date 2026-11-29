export const NEWSLETTER_IMAGE_SIZE_ATTRIBUTE = "data-reader-declared-size";

const MAX_WIDTH_PX = 4096;
const MAX_HEIGHT_PX = 2400;
const MAX_HEIGHT_ONLY_PX = 256;
const MAX_SIDE_RATIO = 12;
const COMPACT_MAX_PX = 32;

const WHOLE_NUMBER = /^\d+$/;
const STORED_SIZE = /^([1-9]\d{0,3})?x([1-9]\d{0,3})?$/;

type DeclaredAxis = { kind: "ignored" } | { kind: "pixels"; value: number };

function readAxis(hint: string | null | undefined): DeclaredAxis {
	const trimmed = (hint ?? "").trim();
	if (!WHOLE_NUMBER.test(trimmed)) return { kind: "ignored" };
	const value = Number(trimmed);
	return value === 0 ? { kind: "ignored" } : { kind: "pixels", value };
}

function sizeOf(axes: { width: DeclaredAxis; height: DeclaredAxis }): string | undefined {
	const { width, height } = axes;
	if (width.kind === "pixels" && width.value > MAX_WIDTH_PX) return undefined;
	if (height.kind === "pixels" && height.value > MAX_HEIGHT_PX) return undefined;
	if (width.kind === "pixels" && height.kind === "pixels") {
		const longer = Math.max(width.value, height.value);
		const shorter = Math.min(width.value, height.value);
		return longer > shorter * MAX_SIDE_RATIO ? undefined : `${width.value}x${height.value}`;
	}
	if (width.kind === "pixels") return `${width.value}x`;
	if (height.kind === "pixels" && height.value <= MAX_HEIGHT_ONLY_PX) return `x${height.value}`;
	return undefined;
}

export function declaredNewsletterImageSize(hints: {
	width: string | null | undefined;
	height: string | null | undefined;
}): string | undefined {
	return sizeOf({ width: readAxis(hints.width), height: readAxis(hints.height) });
}

type StoredAxes = { attribute: string; width: string | undefined; height: string | undefined };

function storedAxes(stored: string | undefined): StoredAxes | undefined {
	const match = STORED_SIZE.exec(stored ?? "");
	if (!match) return undefined;
	const [attribute, width, height] = match;
	return declaredNewsletterImageSize({ width, height }) === attribute ? { attribute, width, height } : undefined;
}

export function newsletterImageBox(stored: string | undefined): { attribute: string; style: string } | undefined {
	const axes = storedAxes(stored);
	if (axes === undefined) return undefined;
	const { attribute, width, height } = axes;
	const declarations = [
		width === undefined ? undefined : `--reader-declared-width:${width}px`,
		width === undefined || height === undefined ? undefined : `--reader-declared-ratio:${width} / ${height}`,
		width === undefined ? `--reader-declared-height:${height}px` : undefined,
	];
	return {
		attribute,
		style: declarations.filter((declaration) => declaration !== undefined).join(";"),
	};
}

export function isCompactNewsletterImage(stored: string | undefined): boolean {
	const axes = storedAxes(stored);
	if (axes?.width === undefined || axes.height === undefined) return false;
	return Number(axes.width) <= COMPACT_MAX_PX && Number(axes.height) <= COMPACT_MAX_PX;
}
