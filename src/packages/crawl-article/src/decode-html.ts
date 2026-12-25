const META_PRESCAN_BYTES = 1024;
const HEADER_CHARSET = /charset\s*=\s*["']?([^\s"';]+)/i;
const META_CHARSET = /<meta\s[^>]*?charset\s*=\s*["']?\s*([^\s"'/>;]+)/i;

function decodeAs(input: { buffer: Buffer; label: string }): string | undefined {
	try {
		return new TextDecoder(input.label, { fatal: input.label === "utf-8" }).decode(input.buffer);
	} catch {
		return undefined;
	}
}

export function decodeHtml(page: { buffer: Buffer; contentType: string }): string {
	const { buffer, contentType } = page;
	const utf8 = decodeAs({ buffer, label: "utf-8" });
	if (utf8 !== undefined) return utf8;
	const declared =
		HEADER_CHARSET.exec(contentType) ?? META_CHARSET.exec(buffer.subarray(0, META_PRESCAN_BYTES).toString("latin1"));
	const decoded = declared === null ? undefined : decodeAs({ buffer, label: declared[1] });
	return decoded ?? new TextDecoder().decode(buffer);
}
