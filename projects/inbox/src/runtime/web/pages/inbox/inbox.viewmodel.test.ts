import {
	AliasNameSchema,
	type InboxAddressEntry,
	InboxAddressSchema,
	InboxTokenSchema,
} from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { toInboxAddressesViewModel } from "./inbox.viewmodel";

function entry(input: {
	name: string;
	address: string;
	disabledAt?: string;
}): InboxAddressEntry {
	return {
		address: InboxAddressSchema.parse(input.address),
		userId: UserIdSchema.parse("user-1"),
		name: AliasNameSchema.parse(input.name),
		token: InboxTokenSchema.parse("3f9a2c"),
		createdAt: "2026-06-23T00:00:00.000Z",
		disabledAt: input.disabledAt,
		purpose: "user-alias",
		readlist: undefined,
		deliveryMode: undefined,
	};
}

describe("toInboxAddressesViewModel", () => {
	it("partitions interleaved entries into active-first lists, keeping creation order inside each partition", () => {
		const vm = toInboxAddressesViewModel([
			entry({
				name: "gmail",
				address: "gmail-aaa111@read.place",
				disabledAt: "2026-06-20T00:00:00.000Z",
			}),
			entry({ name: "my-newsletter", address: "my-newsletter-bbb222@read.place" }),
			entry({
				name: "substack",
				address: "substack-ccc333@read.place",
				disabledAt: "2026-06-22T00:00:00.000Z",
			}),
		]);

		expect(vm.hasAddresses).toBe(true);
		expect(vm.activeAddresses).toEqual([
			{
				name: "my-newsletter",
				address: "my-newsletter-bbb222@read.place",
				addressAriaLabel: "Custom email: my-newsletter",
				copyAriaLabel: "Copy custom email: my-newsletter",
				disableAriaLabel: "Disable custom email: my-newsletter",
				editAriaLabel: "Edit custom email: my-newsletter",
				delivery: { mode: "links", label: "Saves the linked articles" },
			},
		]);
		expect(vm.disabledAddresses).toEqual([
			{
				name: "gmail",
				address: "gmail-aaa111@read.place",
				addressAriaLabel: "Custom email: gmail",
				copyAriaLabel: "Copy custom email: gmail",
				disableAriaLabel: "Disable custom email: gmail",
				editAriaLabel: "Edit custom email: gmail",
				delivery: { mode: "links", label: "Saves the linked articles" },
			},
			{
				name: "substack",
				address: "substack-ccc333@read.place",
				addressAriaLabel: "Custom email: substack",
				copyAriaLabel: "Copy custom email: substack",
				disableAriaLabel: "Disable custom email: substack",
				editAriaLabel: "Edit custom email: substack",
				delivery: { mode: "links", label: "Saves the linked articles" },
			},
		]);
		expect(vm.hasDisabled).toBe(true);
		expect(vm.disabledCount).toBe(2);
		expect(vm.showsListing).toBe(true);
	});

	it("leaves the disabled partition empty when every address is live", () => {
		const vm = toInboxAddressesViewModel([
			entry({ name: "my-newsletter", address: "my-newsletter-bbb222@read.place" }),
			entry({ name: "gmail", address: "gmail-aaa111@read.place" }),
		]);

		expect(vm.hasAddresses).toBe(true);
		expect(vm.activeAddresses).toEqual([
			{
				name: "my-newsletter",
				address: "my-newsletter-bbb222@read.place",
				addressAriaLabel: "Custom email: my-newsletter",
				copyAriaLabel: "Copy custom email: my-newsletter",
				disableAriaLabel: "Disable custom email: my-newsletter",
				editAriaLabel: "Edit custom email: my-newsletter",
				delivery: { mode: "links", label: "Saves the linked articles" },
			},
			{
				name: "gmail",
				address: "gmail-aaa111@read.place",
				addressAriaLabel: "Custom email: gmail",
				copyAriaLabel: "Copy custom email: gmail",
				disableAriaLabel: "Disable custom email: gmail",
				editAriaLabel: "Edit custom email: gmail",
				delivery: { mode: "links", label: "Saves the linked articles" },
			},
		]);
		expect(vm.disabledAddresses).toEqual([]);
		expect(vm.hasDisabled).toBe(false);
		expect(vm.disabledCount).toBe(0);
		expect(vm.showsListing).toBe(true);
	});

	it("reports no addresses for an empty list, keeping the list card up to hold the empty state", () => {
		const vm = toInboxAddressesViewModel([]);

		expect(vm.hasAddresses).toBe(false);
		expect(vm.activeAddresses).toEqual([]);
		expect(vm.disabledAddresses).toEqual([]);
		expect(vm.hasDisabled).toBe(false);
		expect(vm.disabledCount).toBe(0);
		expect(vm.showsListing).toBe(true);
	});

	it("drops the list card when every address is disabled, since it would hold neither a row nor the empty state", () => {
		const vm = toInboxAddressesViewModel([
			entry({
				name: "gmail",
				address: "gmail-aaa111@read.place",
				disabledAt: "2026-06-20T00:00:00.000Z",
			}),
		]);

		expect(vm.hasAddresses).toBe(true);
		expect(vm.activeAddresses).toEqual([]);
		expect(vm.disabledCount).toBe(1);
		expect(vm.showsListing).toBe(false);
	});
});
