import {
	completeMemo,
	completionRequestOf,
	MEMO_KEYS,
	readBookingMemo,
	type BookingMemo,
	type MemoKey,
} from "@shared/domain/bookingMemo";
import { useLayoutEffect, useRef, useState } from "react";
import { useT } from "../../../lib/i18n";
import type { GuestMatch } from "../../../offline";
import { emptyDraft } from "../booking/draft";
import type { NewBooking } from "../booking/useNewBooking";
import { memoMessages } from "./messages";
import {
	fieldsOf,
	groupsOf,
	isSameName,
	isSameRead,
	keysIn,
	memoStoreOf,
	noteWith,
	patchOf,
	reviewOf,
	type Entry,
	type MemoValue,
} from "./patch";
import { useLatest, useLiveState } from "./useLatest";
import { useMemoServer } from "./useMemoServer";
import { useVoiceMemo } from "./useVoiceMemo";

const NONE: ReadonlySet<MemoKey> = new Set();
/** メモから入力する前の、入力欄の値 */
type Originals = { readonly [K in MemoKey]?: Partial<Entry> };

/**
 * #2282 電話のメモを読み取り、予約の入力欄に反映する。
 *
 * 【設計】
 * - 読み取りは端末の中だけで行う（shared/domain/bookingMemo）。通信が切断されていても動作し、
 *   登録は入力欄からの登録と同じ処理（useNewBooking の save → 台帳の操作の列）を通る。
 * - 次のどれかがある間は登録を保留する: 担当者が確認していない項目、入力欄に反映していないメモ、文字にしていない録音。
 *   入力欄を変更した項目は確認済みとする。
 * - 表示する値と登録する値を一致させる。確認した値は入力欄に書き込み、初期値のままにしない。
 *   お客様を選択しているときは、顧客台帳の値とメモの記載を突き合わせる（patch.ts の reviewOf）。
 * - 読み直して記載がなくなった項目は、入力する前の値に戻す。担当者が変更した値は戻さない。
 * - ⚠️ 録音の終了と補完の応答は、後から届く。画面の値は必ず useLatest / useLiveState の参照から読む。
 * - メモの文は、この画面を開いている間だけ持つ。保存も送信もしない。
 */
export function useBookingMemo(source: NewBooking) {
	const t = useT(memoMessages);
	const [isOpen, setIsOpen] = useState(false);
	const server = useMemoServer();
	const latestServer = useLatest(server);
	const latestSource = useLatest(source);
	const [text, setText, latestText] = useLiveState("");
	/** 録音から変換した文を含む。氏名と電話番号も確認の対象にする */
	const isSpoken = useRef(false);
	const [memo, setMemo, latestMemo] = useLiveState<BookingMemo | null>(null);
	/** 入力欄に反映した文、または担当者が «反映しない» とした文 */
	const [settledText, setSettledText] = useState("");
	const [confirmed, setConfirmed, latestConfirmed] = useLiveState(NONE);
	/** 担当者が入力欄で変更した項目。読み直しても元の値に戻さない */
	const edited = useRef(NONE);
	const originals = useRef<Originals>({});
	/** メモの氏名を使用するため、選択を解除したお客様 */
	const [released, setReleased] = useState<GuestMatch | null>(null);
	const [isCut, setIsCut] = useState(false);
	const resultRef = useRef<HTMLDivElement>(null);
	const sectionRef = useRef<HTMLElement>(null);

	// 通信の切断中に、端末に台帳が無い日へ変わっても読み取れるよう、直前の日の店舗の設定と入力欄の値を使う
	const [state, setState] = useState(source.day.state);
	if (source.day.state && source.day.state !== state) setState(source.day.state);
	const latestState = useLatest(state);
	const draft = source.view?.draft;
	const latestDraft = useRef(draft);
	useLayoutEffect(() => {
		if (draft) latestDraft.current = draft;
	});
	const entryNow = (): Entry => ({
		...(latestDraft.current ?? emptyDraft({ partySize: 2, minute: 0, tableId: null })),
		date: latestSource.current.date,
	});

	const mark = (add: readonly MemoKey[], remove: readonly MemoKey[] = []) =>
		setConfirmed(new Set([...latestConfirmed.current, ...add].filter((key) => !remove.includes(key))));
	const enter = ({ date, ...patch }: Partial<Entry>) => {
		const { current: booking } = latestSource;
		if (date !== undefined && date !== booking.date) booking.setDate(date);
		if (Object.keys(patch).length > 0) booking.change(patch);
	};
	/** お客様を選択しているときに、顧客台帳の値を使用する項目 */
	const isFromGuest = (key: MemoKey, guest: GuestMatch | null) =>
		(key === "name" && Boolean(guest?.name)) || (key === "phone" && Boolean(guest?.phoneE164));

	const apply = (after: BookingMemo) => {
		const before = latestMemo.current;
		const { guest } = latestSource.current;
		const changed = MEMO_KEYS.filter((key) => !isSameRead(before, after, key));
		setMemo(after);
		mark([], changed);

		const entry = entryNow();
		const patch: Partial<Entry> = {};
		const put = (next: Partial<Entry>) => Object.assign(patch, next);
		const kept: { [K in MemoKey]?: Partial<Entry> } = { ...originals.current };
		for (const key of changed) {
			const original = edited.current.has(key) ? undefined : kept[key];
			delete kept[key];
			if (original) put(key === "allergies" ? { allergies: withoutRead(entry, original, before) } : original);
			const item = after[key];
			if (item.state === "missing" || isFromGuest(key, guest)) continue;
			const now = { ...entry, ...patch };
			kept[key] = original ?? fieldsOf(now, key);
			put(patchOf({ key, value: item.value } as never, now));
		}
		originals.current = kept;
		edited.current = new Set([...edited.current].filter((key) => !changed.includes(key)));
		// 申し送りに加える文が前回と同じなら、担当者が削除した文を加え直さない
		if (!isSame(notesOf(before), notesOf(after))) {
			put({ staffNote: noteWith(entry.staffNote, notesOf(before), notesOf(after)) });
		}
		enter(patch);
	};
	/** 顧客台帳と担当者のアレルギーを残し、前回のメモから入力した品名だけを除く */
	const withoutRead = (entry: Entry, original: Partial<Entry>, before: BookingMemo | null) => {
		const read = before && before.allergies.state !== "missing" ? before.allergies.value : [];
		return entry.allergies.filter((name) => !read.includes(name) || original.allergies?.includes(name));
	};
	/** 申し送りに残す文。«アレルギーなし» は、登録できる項目が無いので文で残す */
	const notesOf = (read: BookingMemo | null): readonly string[] => {
		if (!read) return [];
		const hasNone = read.allergies.state === "sure" && read.allergies.value.length === 0;
		return hasNone ? [...read.rest, t("noAllergies")] : read.rest;
	};

	const read = async (input: string) => {
		const { current: state } = latestState;
		if (!state || input.trim() === "") return;
		const { today, nowMs, date } = latestSource.current;
		const store = memoStoreOf(state);
		// 前回のメモから入力した日付は、読み直しの基準にしない
		const original = edited.current.has("date") ? undefined : originals.current.date?.date;
		const result = readBookingMemo(input, {
			store,
			nowMs,
			selectedDate: original ?? date,
			isSpoken: isSpoken.current,
		});
		apply(result);
		setSettledText(input);
		// 入力のキーボードを閉じ、読み取りの結果を読み上げの先頭にする
		requestAnimationFrame(() => resultRef.current?.focus());

		if (!latestServer.current.hasCompletion) return;
		const known = { today, courses: store.courses };
		const request = completionRequestOf(input, result, known);
		if (!request) return;
		try {
			const completed = completeMemo(result, await latestServer.current.complete(request), known);
			// 待っている間に書き直していたら、古い文の結果を入れない
			if (latestText.current !== input) return;
			// 待っている間に担当者が入力した項目は、書き換えない
			const entered = Object.fromEntries([...latestConfirmed.current].map((key) => [key, result[key]]));
			apply({ ...completed, ...entered });
		} catch {
			// 補完できなくても、規則で読み取った結果はもう入力欄にある
		}
	};

	const write = (next: string) => {
		setText(next);
		if (next.trim() === "") isSpoken.current = false;
	};
	const voice = useVoiceMemo({
		transcribe: server.transcribe,
		onText: (heard, wasCut) => {
			setIsCut(wasCut);
			// 録音している間に入力した文も残す
			const next = [latestText.current.trim(), heard].filter(Boolean).join("\n");
			setText(next);
			isSpoken.current = true;
			void read(next);
		},
	});

	const { guest } = source;
	const review = memo && reviewOf(memo, { entry: draft ? { ...draft, date: source.date } : null, guest, released });
	const groups = review && groupsOf(review, confirmed);
	const pendingCount = groups?.pending.length ?? 0;
	const isUnsettled = text.trim() !== "" && text.trim() !== settledText.trim();
	const isRecordingLeft =
		voice.state.phase === "recording" ||
		voice.state.phase === "converting" ||
		(voice.state.phase === "failed" && voice.state.problem === "unsent");
	const hold = isRecordingLeft
		? t("recordingBlock")
		: isUnsettled
			? t(memo ? "changedBlock" : "unreadBlock")
			: pendingCount > 0
				? t("pendingBlock", { n: pendingCount })
				: null;

	const edit = (keys: readonly MemoKey[]) => {
		edited.current = new Set([...edited.current, ...keys]);
		mark(keys);
	};
	/** 選択を解除し、メモに記載された氏名と電話番号に戻す */
	const release = () => {
		source.pickGuest(null);
		if (!memo || !guest) return;
		setReleased(guest);
		mark([], ["name", "phone", "allergies"]);
		for (const key of ["name", "phone"] as const) {
			const item = memo[key];
			if (item.state === "missing") continue;
			originals.current = { ...originals.current, [key]: { [key]: "" } };
			enter(patchOf({ key, value: item.value }, entryNow()));
		}
	};
	const pickGuest = (next: GuestMatch | null) => {
		if (!next) return release();
		source.pickGuest(next);
		setReleased(null);
		// 氏名は、お客様を選択した時点で確定する。電話番号は、メモの記載と異なれば改めて確認する
		mark(["name"], ["phone"]);
		const { name: _name, phone: _phone, allergies, ...others } = originals.current;
		originals.current = {
			...others,
			...(allergies && { allergies: { allergies: [...(allergies.allergies ?? []), ...next.allergies] } }),
		};
	};
	const booking: NewBooking = {
		...source,
		setDate: (date) => {
			edit(["date"]);
			source.setDate(date);
		},
		change: (patch) => {
			edit(keysIn(patch));
			source.change(patch);
		},
		pickGuest,
		blockedReason: hold ?? source.blockedReason,
		save: async () => {
			if (hold === null) return source.save();
			(isUnsettled || isRecordingLeft ? sectionRef : resultRef).current?.focus();
			return null;
		},
	};
	/** 候補から選択した値、または表示している値で確定する */
	const confirm = <K extends MemoKey>(key: K, chosen?: MemoValue<K>) => {
		if (!review) return;
		const item = review[key];
		const shownValue = item.state === "missing" ? undefined : (item.value as MemoValue<K>);
		// null は «席のみ»。候補を選択していないこと（undefined）と区別する
		const value = chosen === undefined ? shownValue : chosen;
		if (key === "name" && guest && value !== undefined && !isSameName(value as string, guest.name)) release();
		const entry = entryNow();
		const shown = fieldsOf(entry, key);
		if (value === undefined) enter(shown);
		else if (item.state === "check" && item.why === "guest_released" && key === "allergies") {
			enter({ allergies: value as readonly string[] });
		} else {
			const patch = patchOf({ key, value } as never, entry);
			const isShown = Object.entries(shown).every(([field, now]) => isSame(patch[field as keyof Entry], now));
			// 同じ値なら、担当者が選択した卓などを変えない
			enter(isShown ? shown : patch);
			if (!isShown) originals.current = { [key]: shown, ...originals.current };
		}
		mark([key]);
	};
	return {
		booking,
		memo: {
			isOpen,
			open: () => setIsOpen(true),
			text,
			write,
			read: () => {
				setIsCut(false);
				void read(latestText.current);
			},
			canRead: state !== null,
			/** 入力欄に反映していないメモがある */
			isUnsettled,
			/** メモを入力欄に反映せずに登録へ進む */
			skip: () => setSettledText(text),
			isCut,
			voice,
			recording: server.recording,
			result: review,
			groups,
			resultRef,
			sectionRef,
			confirm,
		},
	};
}
export type BookingMemoControl = ReturnType<typeof useBookingMemo>["memo"];

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
