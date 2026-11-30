export function refusedAsUnsafe(failure: { reason: string; cause?: unknown }): boolean {
	if (failure.reason === "unsafe-url") return true;
	let current = failure.cause;
	while (typeof current === "object" && current !== null) {
		if ("code" in current && current.code === "EBLOCKEDADDRESS") return true;
		current = "cause" in current ? current.cause : undefined;
	}
	return false;
}
