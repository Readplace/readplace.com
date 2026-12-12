const PROXY_TUNNEL_REFUSAL = /^Proxy response \((\d{3})\) !== 200 when HTTP Tunneling$/;

export function proxyTunnelRefusalStatus(link: unknown): number | undefined {
	if (!(link instanceof Error) || !("code" in link) || link.code !== "UND_ERR_ABORTED") return undefined;
	const match = PROXY_TUNNEL_REFUSAL.exec(link.message);
	return match === null ? undefined : Number(match[1]);
}
