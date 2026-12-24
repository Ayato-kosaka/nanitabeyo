import type { DeviceHeartbeatResult } from "@shared/contracts/identity";
import { useEffect } from "react";
import { apiFetch, storePath } from "../lib/api";
import { env } from "../lib/env";
import { replaceDeviceKey, useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { useLedger } from "../offline";

const EVERY_MS = 60_000;

/** 共用端末が «生きている・未送信が何件ある» を知らせる。店長は自分の画面から、送れていない端末に気づける */
export function useDeviceHeartbeat(): void {
	const session = useSession();
	const { store } = useStore();
	const ledger = useLedger();
	const isDevice = session.status === "signed_in" && session.via === "device";
	useEffect(() => {
		if (!isDevice) return;
		const beat = async () => {
			if (!navigator.onLine) return;
			const send = async () => {
				const { newKey } = await apiFetch<DeviceHeartbeatResult>(storePath(store.id, "/device-heartbeat"), {
					method: "POST",
					body: { appVersion: env.version, pendingCount: ledger.status.get().pendingCount, acceptsNewKey: true },
				});
				if (newKey) replaceDeviceKey(newKey);
			};
			// 2 つのタブが同時に鍵を入れ替えると、片方が旧い鍵を保存し直してしまう
			await (navigator.locks ? navigator.locks.request("nb-device-heartbeat", send) : send());
		};
		const run = () => void beat().catch(() => {});
		run();
		const timer = setInterval(run, EVERY_MS);
		return () => clearInterval(timer);
	}, [isDevice, store.id, ledger]);
}
