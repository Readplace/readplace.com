export function toFetchHeaders(headers: Readonly<Record<string, string>>): Headers {
	const fetchHeaders = new Headers();
	for (const [name, joinedValues] of Object.entries(headers)) {
		for (const value of joinedValues.split("\n")) fetchHeaders.append(name, value);
	}
	return fetchHeaders;
}
