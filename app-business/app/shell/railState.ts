import { useMemo } from "react";
import { createExternalStore, useExternalStore } from "../lib/externalStore";
import { useMediaQuery } from "../lib/useMediaQuery";
import type { SectionKey } from "../nav/screens";

/**
 * #2243 左の移動を開いているか。端末ごとに覚える。
 *
 * 【設計】予約台帳は横幅が要るので、台帳とそれ以外を別々に覚え、台帳の初期値だけを折りたたみにする。
 * 1280px より狭い画面では、この値に関わらず折りたたむ（tokens.css の --rail-w）。
 */
const KEYS = { ledger: "nb-business-rail-ledger", other: "nb-business-rail" } as const;
type Place = keyof typeof KEYS;

function read(place: Place): boolean {
	try {
		const saved = localStorage.getItem(KEYS[place]);
		if (saved) return saved === "open";
	} catch {
		// 保存を使えない端末と、事前生成のときは、初期値のまま
	}
	return place === "other";
}
const stores = { ledger: createExternalStore(read("ledger")), other: createExternalStore(read("other")) };

export function useRail(section: SectionKey | null): { isOpen: boolean; toggle: () => void } {
	const place: Place = section === "ledger" ? "ledger" : "other";
	const isOpen = useExternalStore(stores[place]);
	const isWide = useMediaQuery("(min-width: 80rem)");
	return useMemo(
		() => ({
			isOpen: isOpen && isWide,
			toggle: () => {
				stores[place].set(!isOpen);
				try {
					localStorage.setItem(KEYS[place], isOpen ? "closed" : "open");
				} catch {
					// この場の表示だけ切り替える
				}
			},
		}),
		[isOpen, isWide, place],
	);
}
