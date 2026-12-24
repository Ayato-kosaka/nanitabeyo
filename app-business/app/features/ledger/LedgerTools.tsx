import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

const SlotContext = createContext<HTMLElement | null>(null);
export const LedgerToolsProvider = SlotContext;

/** 台帳の 4 つの表示が、切り替えの帯の右側へ自分の道具（見分け方・倍率・絞り込み）を差し込む */
export function LedgerTools({ children }: { children: ReactNode }) {
	const slot = useContext(SlotContext);
	return slot ? createPortal(children, slot) : null;
}
