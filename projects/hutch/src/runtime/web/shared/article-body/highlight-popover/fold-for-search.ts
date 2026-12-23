function foldUnit(unit: string): string {
	return unit.normalize("NFD").charAt(0).toLowerCase();
}

export function foldForSearch(text: string): string {
	return text.replace(/[A-Z]+/g, (run) => run.toLowerCase()).replace(/[\u0080-\uFFFF]/g, foldUnit);
}
