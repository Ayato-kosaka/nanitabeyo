import {
	completeMemo,
	completionRequestOf,
	MEMO_KEYS,
	readBookingMemo,
	type BookingMemo,
	type MemoKey,
} from "@shared/domain/bookingMemo";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../../lib/i18n";
import type { GuestMatch } from "../../../offline";
import { emptyDraft, type BookingDraft } from "../booking/draft";
import type { NewBooking } from "../booking/useNewBooking";
import { memoMessages } from "./messages";
import { groupsOf, isSameRead, keysIn, memoStoreOf, noteWith, patchOf, type MemoValue } from "./patch";
import { useMemoServer } from "./useMemoServer";

/**
 * #2282 電話のメモを読み取り、予約の入力欄に反映する。
 *
 * 【設計】
 * - 読み取りは端末の中だけで行う（shared/domain/bookingMemo）。通信が切断されていても動作し、
 *   登録は入力欄からの登録と同じ処理（useNewBooking の save → 台帳の操作の列）を通る。
 * - 確信の低い項目を担当者が確認するまで、登録のボタンを押せなくする。入力欄を変更した項目は確認済みとする。
 * - メモの文は、この画面を開いている間だけ持つ。保存も送信もしない。
 */
export function useBookingMemo(source: NewBooking) {
	const t = useT(memoMessages);
	const [isOpen, setIsOpen] = useState(false);
	const server = useMemoServer(isOpen);
	const [text, setText] = useState("");
	const [isSpoken, setIsSpoken] = useState(false);
	const [memo, setMemo] = useState<BookingMemo | null>(null);
	const [confirmed, setConfirmed] = useState<ReadonlySet<MemoKey>>(new Set());
	const resultRef = useRef<HTMLDivElement>(null);
	const latestText = useRef(text);
	const latestDraft = useRef(source.view?.draft);
	useEffect(() => {
		if (source.view) latestDraft.current = source.view.draft;
	});

	// 通信の切断中に、端末に台帳が無い日へ変わっても読み取れるよう、直前の日の店舗の設定を使う
	const [state, setState] = useState(source.day.state);
	if (source.day.state && source.day.state !== state) setState(source.day.state);
	/** 補完の応答を待つ間に確認された項目も見分けられるよう、最新の値を持つ */
	const latestConfirmed = useRef(confirmed);
	const mark = useCallback((keys: Iterable<MemoKey>) => {
		latestConfirmed.current = new Set(keys);
		setConfirmed(latestConfirmed.current);
	}, []);
	const confirm = useCallback((...keys: readonly MemoKey[]) => mark([...latestConfirmed.current, ...keys]), [mark]);

	const apply = (before: BookingMemo | null, after: BookingMemo) => {
		const changed = MEMO_KEYS.filter((key) => !isSameRead(before, after, key));
		setMemo(after);
		mark([...latestConfirmed.current].filter((key) => !changed.includes(key)));

		const current = latestDraft.current ?? emptyDraft({ partySize: 2, minute: 0, tableId: null });
		const party = after.party.state === "missing" ? current.partySize : after.party.value.partySize;
		let patch: Partial<BookingDraft> = {};
		for (const key of changed) {
			const item = after[key];
			if (item.state === "missing") continue;
			// 顧客台帳から選んだお客様の氏名と電話番号を、書き換えない
			if (source.guest && (key === "name" || key === "phone")) continue;
			if (key === "date") source.setDate(item.value as string);
			else patch = { ...patch, ...patchOf({ key, value: item.value } as never, { ...current, partySize: party }) };
		}
		if (before?.rest !== after.rest) {
			const staffNote = noteWith(current.staffNote, before?.rest ?? [], after.rest);
			if (staffNote !== current.staffNote) patch.staffNote = staffNote;
		}
		source.change(patch);
	};

	const read = async (input = text, spoken = isSpoken) => {
		if (!state || input.trim() === "") return;
		const store = memoStoreOf(state);
		const result = readBookingMemo(input, {
			store,
			nowMs: source.nowMs,
			selectedDate: source.date,
			isSpoken: spoken,
		});
		apply(memo, result);
		// 入力のキーボードを閉じ、読み取りの結果を読み上げの先頭にする
		requestAnimationFrame(() => resultRef.current?.focus());

		if (!server.hasCompletion) return;
		const known = { today: source.today, courses: store.courses };
		const request = completionRequestOf(input, result, known);
		if (!request) return;
		try {
			const completed = completeMemo(result, await server.complete(request), known);
			// 待っている間に書き直していたら、古い文の結果を入れない
			if (latestText.current !== input) return;
			// 待っている間に担当者が入力した項目は、書き換えない
			const entered = Object.fromEntries([...latestConfirmed.current].map((key) => [key, result[key]]));
			apply(result, { ...completed, ...entered });
		} catch {
			// 補完できなくても、規則で読み取った結果はもう入力欄にある
		}
	};

	const write = (next: string) => {
		latestText.current = next;
		setText(next);
		if (next.trim() === "") setIsSpoken(false);
	};
	const hear = (heard: string) => {
		const next = [text.trim(), heard].filter(Boolean).join("\n");
		write(next);
		setIsSpoken(true);
		void read(next, true);
	};

	const groups = memo ? groupsOf(memo, confirmed) : null;
	const pendingCount = groups?.pending.length ?? 0;
	const booking: NewBooking = {
		...source,
		setDate: (date) => {
			confirm("date");
			source.setDate(date);
		},
		change: (patch) => {
			confirm(...keysIn(patch));
			source.change(patch);
		},
		pickGuest: (guest: GuestMatch | null) => {
			confirm("name");
			source.pickGuest(guest);
		},
		blockedReason: pendingCount > 0 ? t("pendingBlock", { n: pendingCount }) : source.blockedReason,
		save: async () => {
			if (pendingCount === 0) return source.save();
			resultRef.current?.focus();
			return null;
		},
	};
	return {
		booking,
		memo: {
			isOpen,
			open: () => setIsOpen(true),
			text,
			write,
			read: () => void read(),
			canRead: state !== null,
			hear,
			result: memo,
			groups,
			resultRef,
			recording: server.recording,
			transcribe: server.transcribe,
			/** 候補から選んだ・表示している値でよいと確認した */
			confirm: <K extends MemoKey>(key: K, value?: MemoValue<K>) => {
				if (value === undefined) return confirm(key);
				if (key === "date") return booking.setDate(value as string);
				const draft = source.view?.draft ?? emptyDraft({ partySize: 2, minute: 0, tableId: null });
				booking.change(patchOf({ key, value } as never, draft));
			},
		},
	};
}
export type BookingMemoControl = ReturnType<typeof useBookingMemo>["memo"];
