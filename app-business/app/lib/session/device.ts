import type { DeviceCredential } from "@shared/contracts/identity";
import { apiFetch } from "../api";

/**
 * #2197 店に置く共用の端末。人ではなく «端末» がログインしていて、押す人は番号（PIN）で切り替わる。
 * 登録: 店長の画面で 8 文字のコードを出す → この端末で打つ → 端末の鍵を受け取る。
 */
export type { DeviceCredential };

const KEY = "nb-business-device";
export function readDevice(): DeviceCredential | null {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? "null") as DeviceCredential | null;
	} catch {
		return null;
	}
}
export function writeDevice(device: DeviceCredential | null): void {
	if (device) localStorage.setItem(KEY, JSON.stringify(device));
	else localStorage.removeItem(KEY);
}

let staffSession: string | null = null;
/** 操作者の鍵。画面を読み直すと消え、もう一度番号を打つ */
export const setStaffSession = (token: string | null) => {
	staffSession = token;
};
export const deviceHeaders = (device: DeviceCredential) => ({
	authorization: `Device ${device.key}`,
	...(staffSession ? { "x-staff-session": staffSession } : {}),
});

export const claimDevice = (code: string) =>
	apiFetch<DeviceCredential>("/v1/business/devices/claim", {
		method: "POST",
		isPublic: true,
		body: { code: code.trim().toUpperCase().replaceAll("-", "") },
	});
