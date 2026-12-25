import assert from "node:assert";

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com/";

export type DomNode = {
	nodeName: string;
	backendNodeId: number;
	attributes?: string[];
	children?: DomNode[];
	shadowRoots?: DomNode[];
};

export function findCheckbox(node: DomNode): DomNode | undefined {
	if (node.nodeName === "INPUT" && node.attributes?.includes("checkbox")) return node;
	for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
		const found = findCheckbox(child);
		if (found !== undefined) return found;
	}
	return undefined;
}

export function centreInPage({ frame, checkbox }: { frame: readonly number[]; checkbox: readonly number[] }): { x: number; y: number } {
	const [frameLeft, frameTop] = frame;
	const [left, top, , , right, bottom] = checkbox;
	assert(frameLeft !== undefined && frameTop !== undefined, "a box model quad starts with its top-left corner");
	assert(left !== undefined && top !== undefined && right !== undefined && bottom !== undefined, "a box model quad holds four corners");
	return { x: frameLeft + (left + right) / 2, y: frameTop + (top + bottom) / 2 };
}
