import { embedMessageFromHost, type EmbedMessageFromHost, type EmbedMessageToHost } from "@shared/contracts/partner";

/** 省略形の型。`source` は送るときに付ける */
export type ToHost = EmbedMessageToHost extends infer M
	? M extends { source: string }
		? Omit<M, "source">
		: never
	: never;
type NativeBridges = {
	webkit?: { messageHandlers?: { reservationBook?: { postMessage: (message: string) => void } } };
	ReservationBookHost?: { postMessage: (message: string) => void };
};

const ASK_TIMEOUT_MS = 3_000;
const isFramed = () => window.parent !== window;

/**
 * この画面を埋め込んでいる親のサイト。埋め込みでなければ null。
 *
 * 【設計】ancestorOrigins はブラウザが入れる値なので、親のページは偽れない。無いブラウザでは親へ
 * 呼びかけ、返事に付く event.origin（これもブラウザが入れる）を使う。どちらも最後の判定はサーバーがする。
 */
export function findParentOrigin(): Promise<string | null> {
	if (!isFramed()) return Promise.resolve(null);
	const known = location.ancestorOrigins?.[0];
	if (known) return Promise.resolve(known);
	return new Promise((resolve) => {
		const finish = (origin: string | null) => {
			removeEventListener("message", onMessage);
			clearTimeout(timer);
			resolve(origin);
		};
		const onMessage = (event: MessageEvent) => {
			if (event.source === window.parent && embedMessageFromHost.safeParse(event.data).success) finish(event.origin);
		};
		const timer = setTimeout(() => finish(null), ASK_TIMEOUT_MS);
		addEventListener("message", onMessage);
		// 相手が分かる前なので、宛先を絞れない。店舗やお客様の情報は入れない
		window.parent.postMessage({ source: "reservation-book", type: "ready", version: 1 }, "*");
	});
}

/** 親の画面へ知らせる。宛先は、開くときにサーバーが許可したサイトだけ */
export function postToHost(message: ToHost, parentOrigin: string | null): void {
	const body = { source: "reservation-book", ...message };
	if (isFramed()) {
		if (parentOrigin) window.parent.postMessage(body, parentOrigin);
		return;
	}
	const { webkit, ReservationBookHost } = window as NativeBridges;
	const text = JSON.stringify(body);
	webkit?.messageHandlers?.reservationBook?.postMessage(text);
	ReservationBookHost?.postMessage(text);
}

export function onHostMessage(
	parentOrigin: string | null,
	listener: (message: EmbedMessageFromHost) => void,
): () => void {
	const onMessage = (event: MessageEvent) => {
		// アプリの中の WebView では、同じページへ入れた script から届く
		const isFromHost = isFramed()
			? event.source === window.parent && event.origin === parentOrigin
			: event.origin === location.origin;
		if (!isFromHost) return;
		const parsed = embedMessageFromHost.safeParse(event.data);
		if (parsed.success) listener(parsed.data);
	};
	addEventListener("message", onMessage);
	return () => removeEventListener("message", onMessage);
}
