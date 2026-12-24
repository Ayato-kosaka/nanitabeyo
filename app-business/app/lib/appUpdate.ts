import type { Workbox } from "workbox-window";
import { createExternalStore, useExternalStore } from "./externalStore";
import { log } from "./log";

/**
 * #2197 Service Worker の登録と、新しい版への切り替え。
 *
 * 【設計】新しい版が届いても勝手に切り替えない。営業中に画面が変わると、打ちかけの予約が消える。
 * 帯に «新しい版があります» を出し、送っていない操作が 0 件のときに人が押したら切り替える。
 */
const ready = createExternalStore<Workbox | null>(null);
let isRegistered = false;

/** 管理画面を開いたときに 1 回だけ。紹介のページでは呼ばない（初めて来た人の端末に残さない） */
export function registerServiceWorker(): void {
	if (isRegistered || !("serviceWorker" in navigator) || import.meta.env.DEV) return;
	isRegistered = true;
	void import("workbox-window").then(async ({ Workbox }) => {
		const workbox = new Workbox("/sw.js");
		workbox.addEventListener("waiting", () => ready.set(workbox));
		try {
			await workbox.register({ immediate: true });
		} catch {
			// 登録できなくても画面は動く。切断中に開き直せないだけ
			log("sw_register_failed", {}, "warn");
			return;
		}
		// 台帳は何日も開いたままになる。開き直さなくても新しい版に気づけるようにする
		setInterval(() => void workbox.update().catch(() => {}), 30 * 60 * 1000);
	});
}

export const useIsUpdateReady = () => useExternalStore(ready) !== null;
export function applyUpdate(): void {
	const workbox = ready.get();
	if (!workbox) return;
	workbox.addEventListener("controlling", () => location.reload());
	workbox.messageSkipWaiting();
}
