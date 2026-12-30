import { isServiceDate } from "@shared/domain/serviceDate";
import { useCallback } from "react";
import { useSearchParams } from "react-router";
import { useToday } from "../../offline";

/**
 * 台帳の «どの日・どの予約» は URL が持つ（?date= ?r= ?new=1）。4 つの表示を行き来しても日が変わらず、
 * 戻るボタンで詳細が閉じ、読み直しても同じ所に戻る。
 */
export function useLedgerDate(): { date: string; today: string; setDate: (date: string) => void } {
	const today = useToday();
	const [params, setParams] = useSearchParams();
	const requested = params.get("date");
	const date = isServiceDate(requested) ? requested : today;
	const setDate = useCallback(
		(next: string) =>
			setParams(
				(current) => {
					if (next === today) current.delete("date");
					else current.set("date", next);
					current.delete("r");
					return current;
				},
				{ replace: true },
			),
		[setParams, today],
	);
	return { date, today, setDate };
}

export function useSelectedReservation(): [string | null, (id: string | null) => void] {
	const [params, setParams] = useSearchParams();
	const select = useCallback(
		(id: string | null) =>
			setParams(
				(current) => {
					if (id) current.set("r", id);
					else current.delete("r");
					return current;
				},
				// 札から札へ移るたびに履歴を積むと、戻るを何度も押すことになる
				{ replace: true, preventScrollReset: true },
			),
		[setParams],
	);
	return [params.get("r"), select];
}

export type NewReservationDraft = { tableId: string | null; minute: number | null };
export function useNewReservation(): {
	draft: NewReservationDraft | null;
	open: (draft?: Partial<NewReservationDraft>) => void;
	close: () => void;
} {
	const [params, setParams] = useSearchParams();
	const open = useCallback(
		(draft: Partial<NewReservationDraft> = {}) =>
			setParams((current) => {
				current.set("new", "1");
				current.delete("r");
				if (draft.tableId) current.set("table", draft.tableId);
				if (draft.minute != null) current.set("at", String(draft.minute));
				return current;
			}),
		[setParams],
	);
	const close = useCallback(
		() =>
			setParams(
				(current) => {
					for (const key of ["new", "table", "at"]) current.delete(key);
					return current;
				},
				{ replace: true },
			),
		[setParams],
	);
	const at = params.get("at");
	return {
		draft: params.get("new")
			? { tableId: params.get("table"), minute: at && /^\d+$/.test(at) ? Number(at) : null }
			: null,
		open,
		close,
	};
}
