import type { BrowserEgress } from "../../domain/render-crawl/render-page.types";

export type LaunchEgress = { kind: "direct"; server: string } | Exclude<BrowserEgress, { kind: "direct" }>;

const LAUNCH_ARGS = ["--block-new-web-contents", "--proxy-bypass-list=<-loopback>"];

function egressArgs(egress: LaunchEgress): string[] {
	if (egress.kind === "direct") return [`--proxy-server=${egress.server}`];
	const proxyServer = `--proxy-server=${egress.proxy.server}`;
	return egress.kind === "web-unlocker" ? [proxyServer, "--ignore-certificate-errors"] : [proxyServer];
}

export function browserLaunchArgs(params: { inheritedArgs: readonly string[]; egress: LaunchEgress }): string[] {
	return [...params.inheritedArgs, ...LAUNCH_ARGS, ...egressArgs(params.egress)];
}
