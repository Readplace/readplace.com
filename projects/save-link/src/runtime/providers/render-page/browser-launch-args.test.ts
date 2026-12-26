import assert from "node:assert/strict";
import { browserLaunchArgs } from "./browser-launch-args";

const inheritedArgs = ["--no-sandbox", "--single-process"];
const proxy = { server: "http://brd.superproxy.io:33335", username: "brd-customer-c1-zone-z1", password: "secret-pass" };

describe("browserLaunchArgs", () => {
	it("routes a direct render through its own route server, loopback hosts included", () => {
		assert.deepEqual(browserLaunchArgs({ inheritedArgs, egress: { kind: "direct", server: "socks5://127.0.0.1:49152" } }), [
			"--no-sandbox",
			"--single-process",
			"--block-new-web-contents",
			"--proxy-bypass-list=<-loopback>",
			"--proxy-server=socks5://127.0.0.1:49152",
		]);
	});

	it("routes a residential render through the proxy server with normal TLS and no credentials", () => {
		assert.deepEqual(browserLaunchArgs({ inheritedArgs, egress: { kind: "residential", proxy } }), [
			"--no-sandbox",
			"--single-process",
			"--block-new-web-contents",
			"--proxy-bypass-list=<-loopback>",
			"--proxy-server=http://brd.superproxy.io:33335",
		]);
	});

	it("routes a web unlocker render through the proxy server and accepts its certificate, with no credentials", () => {
		assert.deepEqual(browserLaunchArgs({ inheritedArgs, egress: { kind: "web-unlocker", proxy } }), [
			"--no-sandbox",
			"--single-process",
			"--block-new-web-contents",
			"--proxy-bypass-list=<-loopback>",
			"--proxy-server=http://brd.superproxy.io:33335",
			"--ignore-certificate-errors",
		]);
	});
});
