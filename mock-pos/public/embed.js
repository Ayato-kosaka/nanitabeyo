/**
 * 台帳の画面を iframe で開く。URL は 1 回だけ・60 秒なので、開くたびにサーバーから取る。
 * 届いたメッセージは、開いた台帳の origin と、その iframe からのものだけを受け取る。
 */
const RELAUNCH_WAIT_MS = 10_000;

export class LedgerFrame {
	constructor(host, { launch, onMessage, onError }) {
		this.host = host;
		this.launch = launch;
		this.onMessage = onMessage;
		this.onError = onError;
		this.frame = null;
		this.origin = null;
		this.openedMs = 0;
		this.isReady = false;
		addEventListener("message", (this.listener = (event) => this.receive(event)));
	}
	async open() {
		this.openedMs = Date.now();
		this.isReady = false;
		this.host.dataset.state = "loading";
		try {
			const { url } = await this.launch();
			this.origin = new URL(url).origin;
			const frame = document.createElement("iframe");
			frame.title = "予約台帳";
			frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
			frame.setAttribute("referrerpolicy", "no-referrer");
			frame.src = url;
			this.host.replaceChildren(frame);
			this.frame = frame;
			this.host.dataset.state = "open";
		} catch (error) {
			this.host.dataset.state = "failed";
			this.host.replaceChildren();
			this.onError(error.message);
		}
	}
	post(message) {
		if (this.isReady) this.frame.contentWindow.postMessage({ source: "pos", ...message }, this.origin);
	}
	receive(event) {
		if (!this.frame || event.source !== this.frame.contentWindow || event.origin !== this.origin) return;
		if (event.data?.source !== "reservation-book") return;
		if (event.data.type === "ready") this.isReady = true;
		// 有効期限が切れたら、URL を取り直して開き直す
		if (event.data.type === "auth.required" && Date.now() - this.openedMs > RELAUNCH_WAIT_MS) void this.open();
		this.onMessage(event.data);
	}
	close() {
		removeEventListener("message", this.listener);
		this.host.replaceChildren();
		this.frame = null;
	}
}
