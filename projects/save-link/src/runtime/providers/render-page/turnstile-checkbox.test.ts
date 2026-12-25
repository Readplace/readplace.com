import { centreInPage, type DomNode, findCheckbox } from "./turnstile-checkbox";

const node = (nodeName: string, rest: Partial<DomNode> = {}): DomNode => ({ nodeName, backendNodeId: 0, ...rest });

describe("findCheckbox", () => {
	it("finds the checkbox inside the widget's closed shadow root", () => {
		const checkbox = node("INPUT", { backendNodeId: 42, attributes: ["type", "checkbox"] });
		const widget = node("#document", {
			children: [node("HTML", { children: [node("BODY", { shadowRoots: [node("#document-fragment", { children: [node("LABEL", { children: [checkbox] })] })] })] })],
		});

		expect(findCheckbox(widget)).toBe(checkbox);
	});

	it("finds nothing while the widget is still checking the browser", () => {
		const widget = node("#document", { children: [node("INPUT", { attributes: ["type", "hidden"] }), node("INPUT"), node("DIV")] });

		expect(findCheckbox(widget)).toBeUndefined();
	});
});

describe("centreInPage", () => {
	it("moves the checkbox's centre from the widget's frame to the page", () => {
		const frame = [300, 200, 600, 200, 600, 265, 300, 265];
		const checkbox = [16, 20, 40, 20, 40, 44, 16, 44];

		expect(centreInPage({ frame, checkbox })).toEqual({ x: 328, y: 232 });
	});
});
