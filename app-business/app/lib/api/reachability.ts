/**
 * #2197 «店の回線が切れた» と «こちらのサーバーが止まった» を見分ける。
 * 後者でテザリングを勧めると、店は直らない対処を営業中にさせられる。
 *
 * navigator.onLine は false だけを信じる（ルーターまで届けば true になる）。
 * /ping.txt は Service Worker を通さない小さな静的ファイル。
 */
export type Reachability = "online" | "line_down" | "server_down";

export async function probe(fetcher: typeof fetch = fetch): Promise<Exclude<Reachability, "online">> {
	if (!navigator.onLine) return "line_down";
	try {
		const response = await fetcher(`/ping.txt?t=${Date.now()}`, {
			cache: "no-store",
			signal: AbortSignal.timeout(4_000),
		});
		return response.ok ? "server_down" : "line_down";
	} catch {
		return "line_down";
	}
}
