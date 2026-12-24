import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../api";
import { onBeforeSignOut, useSession } from "../session";
import { forgetPins } from "./pin";
import type { Me, StoreSummary } from "./types";

const KEY = "nb-business-me";

/**
 * 営業日の切り替わりは «24 時を過ぎた時刻» で持つ（29 = 翌 5 時）。台帳の設定も DB もその形で、
 * この口だけが «5» で返す。2 つの形が混ざると、深夜の予約が 1 日ずれる。
 */
const toLedgerHour = (store: StoreSummary): StoreSummary => ({
	...store,
	dayEndHour: store.dayEndHour < 24 ? store.dayEndHour + 24 : store.dayEndHour,
});

/** 切断中に開いたときのための控え。店の名前と権限だけで、客の情報は入らない */
function readSaved(userId: string): Me | undefined {
	try {
		const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { userId: string; me: Me } | null;
		return saved?.userId === userId ? saved.me : undefined;
	} catch {
		return undefined;
	}
}
onBeforeSignOut(() => {
	localStorage.removeItem(KEY);
	forgetPins();
});

export function useMe() {
	const session = useSession();
	const userId = session.status === "signed_in" ? session.userId : null;
	return useQuery<Me>({
		queryKey: ["me", userId],
		enabled: userId !== null,
		staleTime: 60_000,
		// placeholderData にしない。あちらは取り直しに失敗した瞬間に消え、サーバーが落ちた日に台帳ごと開けなくなる
		initialData: () => (userId ? readSaved(userId) : undefined),
		initialDataUpdatedAt: 0,
		queryFn: async ({ signal }) => {
			const answer = await apiFetch<Me>("/v1/business/me", { signal });
			const me = { ...answer, stores: answer.stores.map(toLedgerHour) };
			try {
				localStorage.setItem(KEY, JSON.stringify({ userId, me }));
			} catch {
				// 残せない端末では、切断中に開き直したときに店を選べない
			}
			return me;
		},
	});
}
