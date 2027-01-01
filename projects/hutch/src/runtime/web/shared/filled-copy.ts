export function filledCopy(message: string, values: Readonly<Record<string, string>>): string {
	return Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(value), message);
}
