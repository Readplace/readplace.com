import assert from "node:assert/strict";
import { AUDIO, BOOK, MEDIA_KINDS, VIDEO } from "@packages/media-contracts";
import {
	acceptAttributeOf,
	detectUploadKind,
	kindsForViewer,
	toUploadStartViewModel,
	transcriptAllowanceOf,
	transcriptAllowanceSecondsOf,
} from "./upload.viewmodel";

describe("kindsForViewer", () => {
	it("offers a member every kind", () => {
		assert.deepEqual(
			kindsForViewer({
				kinds: MEDIA_KINDS,
				guestKinds: ["book"],
				isSignedIn: true,
			}),
			[BOOK, AUDIO, VIDEO],
		);
	});

	it("offers a guest only the guest kinds", () => {
		assert.deepEqual(
			kindsForViewer({
				kinds: MEDIA_KINDS,
				guestKinds: ["book"],
				isSignedIn: false,
			}),
			[BOOK],
		);
	});
});

function mp4Prefix(brand: string): Uint8Array {
	return Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from(`ftyp${brand}`, "latin1"), Buffer.alloc(20)]);
}

describe("detectUploadKind", () => {
	it("takes the kind that claims the file's extension when another kind also sniffs the bytes", () => {
		assert.equal(
			detectUploadKind({ kinds: MEDIA_KINDS, offered: [BOOK, AUDIO, VIDEO], fileName: "talk.MP4", prefix: mp4Prefix("isom") }),
			VIDEO,
		);
	});

	it("finds no kind when the kind that claims the extension is not offered", () => {
		assert.equal(
			detectUploadKind({ kinds: MEDIA_KINDS, offered: [BOOK, AUDIO], fileName: "talk.mp4", prefix: mp4Prefix("isom") }),
			undefined,
		);
	});

	it.each(["isom", "mp42"])("takes a nameless MPEG-4 file of brand %j as video", (brand) => {
		assert.equal(
			detectUploadKind({ kinds: MEDIA_KINDS, offered: [BOOK, AUDIO, VIDEO], fileName: undefined, prefix: mp4Prefix(brand) }),
			VIDEO,
		);
	});

	it.each(["M4A ", "M4B "])("takes a nameless MPEG-4 file of brand %j as audio", (brand) => {
		assert.equal(
			detectUploadKind({ kinds: MEDIA_KINDS, offered: [BOOK, AUDIO, VIDEO], fileName: undefined, prefix: mp4Prefix(brand) }),
			AUDIO,
		);
	});

	it("takes an .m4a file of brand isom as audio", () => {
		assert.equal(
			detectUploadKind({ kinds: MEDIA_KINDS, offered: [BOOK, AUDIO, VIDEO], fileName: "talk.m4a", prefix: mp4Prefix("isom") }),
			AUDIO,
		);
	});

	it("takes a .mov with the qt brand as video", () => {
		assert.equal(
			detectUploadKind({ kinds: MEDIA_KINDS, offered: [BOOK, AUDIO, VIDEO], fileName: "clip.mov", prefix: mp4Prefix("qt  ") }),
			VIDEO,
		);
	});

	it("takes a .m4b with the M4B brand as audio", () => {
		assert.equal(
			detectUploadKind({ kinds: MEDIA_KINDS, offered: [BOOK, AUDIO, VIDEO], fileName: "book.m4b", prefix: mp4Prefix("M4B ") }),
			AUDIO,
		);
	});

	it("refuses a .m4b whose bytes are not audio", () => {
		const epubPrefix = Buffer.alloc(64);
		Buffer.from([0x50, 0x4b, 0x03, 0x04]).copy(epubPrefix, 0);
		Buffer.from("mimetypeapplication/epub+zip").copy(epubPrefix, 30);

		assert.equal(
			detectUploadKind({ kinds: MEDIA_KINDS, offered: [BOOK, AUDIO, VIDEO], fileName: "book.m4b", prefix: epubPrefix }),
			undefined,
		);
	});

	it("sniffs every offered kind when no kind claims the extension", () => {
		assert.equal(
			detectUploadKind({ kinds: MEDIA_KINDS, offered: [BOOK, AUDIO, VIDEO], fileName: "talk.bin", prefix: mp4Prefix("avc1") }),
			VIDEO,
		);
	});
});

describe("toUploadStartViewModel", () => {
	it("names every offered kind in the heading and describes each one", () => {
		const vm = toUploadStartViewModel([BOOK, AUDIO], true, "/upload");

		assert.equal(vm.heading, "Upload a book or an audio file");
		assert.deepEqual(vm.descriptions, [
			"Book: EPUB, DRM-free, up to 200 MB. MOBI and AZW3 are not supported.",
			"Audio: MP3, M4A or M4B, up to 256 MB.",
		]);
	});

	it("names a signed-out viewer a guest and shows them the guest notice", () => {
		const vm = toUploadStartViewModel([BOOK], false, "/upload");

		assert.equal(vm.heading, "Upload a book");
		assert.equal(vm.startPath, "/upload");
		assert.equal(vm.viewer, "guest");
		assert.equal(vm.showsGuestNotice, true);
	});

	it("names a signed-in viewer a member and hides the guest notice", () => {
		const vm = toUploadStartViewModel([BOOK, AUDIO], true, "/upload");

		assert.equal(vm.viewer, "member");
		assert.equal(vm.showsGuestNotice, false);
	});
});

describe("transcriptAllowanceOf", () => {
	it("tells a viewer offered audio the allowance in whole minutes", () => {
		assert.equal(
			transcriptAllowanceOf({ kinds: [BOOK, AUDIO], allowanceSeconds: 1250 }),
			"Audio files get a timestamped transcript, up to 20 minutes a day.",
		);
	});

	it("names video when a viewer is offered it", () => {
		assert.equal(
			transcriptAllowanceOf({ kinds: [BOOK, AUDIO, VIDEO], allowanceSeconds: 1250 }),
			"Audio and video files get a timestamped transcript, up to 20 minutes a day.",
		);
	});

	it("shows no allowance to a viewer offered no metered kind", () => {
		assert.equal(transcriptAllowanceOf({ kinds: [BOOK], allowanceSeconds: 1250 }), undefined);
	});
});

describe("transcriptAllowanceSecondsOf", () => {
	it("gives a viewer offered a metered kind the daily allowance in seconds", () => {
		assert.equal(transcriptAllowanceSecondsOf({ kinds: [BOOK, AUDIO], allowanceSeconds: 1250 }), 1250);
	});

	it("gives no allowance to a viewer offered no metered kind", () => {
		assert.equal(transcriptAllowanceSecondsOf({ kinds: [BOOK], allowanceSeconds: 1250 }), undefined);
	});
});

describe("acceptAttributeOf", () => {
	it("lists every offered kind's file extensions", () => {
		assert.equal(acceptAttributeOf([BOOK, AUDIO]), ".epub,.mp3,.m4a,.m4b");
	});
});
