import { useEffect, useRef } from "react";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Button, DateField, EmptyState, ErrorState, Field, LinkButton, Notice, Panel, SkeletonRows } from "../../../ui";
import { useLedger } from "../../../offline";
import { COMMON_ALLERGENS, ledgerMessages } from "../messages";
import { GuestFields } from "./GuestFields";
import { bookingMessages } from "./messages";
import { DetailFields, MoreFields } from "./MoreFields";
import { MoveReviewDialog } from "./MoveReviewDialog";
import { PartyPicker } from "./PartyPicker";
import { fitOf } from "./placement";
import { SeatResult } from "./SeatResult";
import { TimeGrid } from "./TimeGrid";
import type { NewBooking } from "./useNewBooking";
import { WordPicker } from "./WordPicker";

/** 聞く順に並べる: 日 → 人数 → 時刻 → (入る卓が出る) → 電話 → 名前 → アレルギー */
export function BookingFields({
	booking,
	onOpenReservation,
	isWide = false,
	isMoreOpen = false,
}: {
	booking: NewBooking;
	/** 同じ番号の予約を開く */
	onOpenReservation?: (id: string) => void;
	/** 1 枚の画面では、3 つの面に分けて 2 列に並べ、畳んだ欄も開いておく */
	isWide?: boolean;
	/** コース・要望などの欄を開く。メモから入力した値を、隠したまま登録させない */
	isMoreOpen?: boolean;
}) {
	const t = useT(bookingMessages);
	const shared = useT(ledgerMessages);
	const { store, can } = useStore();
	const ledger = useLedger();
	const { view, date, today, day, change } = booking;
	const result = useRef<HTMLDivElement>(null);
	/** 押した時刻。その時刻の答えが出たら、答えが見える位置まで動かす */
	const pressed = useRef<number | null>(null);
	useEffect(() => {
		if (pressed.current === null || view?.asked.minute !== pressed.current) return;
		pressed.current = null;
		result.current?.scrollIntoView({ block: "nearest" });
	}, [view]);
	const dateField = (
		<div className="-ml-2.5">
			<DateField value={date} today={today} onChange={booking.setDate} size="title" />
		</div>
	);
	if (booking.needsTables) {
		return (
			<EmptyState
				title={shared("noTables")}
				body={shared("noTablesBooking")}
				action={
					can("floor:write") && <LinkButton to={`/app/${store.id}/settings/floor`}>{shared("addTables")}</LinkButton>
				}
			/>
		);
	}
	if (!view) {
		return (
			<div className="flex flex-col gap-5">
				{dateField}
				{day.error ? (
					<ErrorState error={day.error} onRetry={() => void ledger.load(date)} />
				) : (
					<SkeletonRows count={5} />
				)}
			</div>
		);
	}
	const { state, draft } = view;
	const pickMinute = (minute: number) => {
		pressed.current = minute;
		const slot = view.placement.slots.find((one) => one.minute === minute);
		// 席の移動は、卓を «おまかせ» にしたときだけ計算する。台帳の卓から開いた画面でも、時刻を選んだら案を出す
		change(slot && fitOf(slot) === "move" ? { minute, tableId: null } : { minute });
	};
	const when = (
		<>
			{dateField}
			<div className="flex flex-col gap-5">
				<Field label={t("partySize")}>
					<PartyPicker value={draft.partySize} onChange={(partySize) => change({ partySize })} />
				</Field>
				<Field label={t("times")}>
					<TimeGrid
						state={state}
						slots={view.placement.slots}
						value={draft.minute}
						onChange={pickMinute}
						fromMs={date === today ? booking.nowMs - state.settings.slotMinutes * 60_000 : 0}
					/>
				</Field>
				{/* スマートフォンでは、時刻の一覧の下にある答えが、画面の下部に固定した操作の欄に隠れる */}
				<div
					ref={result}
					className={
						isWide
							? "scroll-mt-20 scroll-mb-[calc(var(--action-bar-h,72px)+16px)] max-md:scroll-mb-[calc(var(--action-bar-h,72px)+72px+env(safe-area-inset-bottom))]"
							: "scroll-my-3"
					}>
					<SeatResult
						state={state}
						draft={draft}
						placement={view.placement}
						preview={view.preview}
						reservationId={booking.id}
						offline={view.offline}
						onChange={change}
					/>
				</div>
				{booking.review && <MoveReviewDialog state={state} review={booking.review} />}
			</div>
		</>
	);
	const who = (
		<div className="flex flex-col gap-5">
			<GuestFields
				state={state}
				draft={draft}
				guest={booking.guest}
				onChange={change}
				onPick={booking.pickGuest}
				errors={booking.errors}
			/>
			{view.duplicate && (
				<Notice
					tone="warn"
					action={
						onOpenReservation && (
							<Button onClick={() => onOpenReservation(view.duplicate!.id)}>{t("openDuplicate")}</Button>
						)
					}>
					{t("duplicate", { who: view.duplicate.who })}
				</Notice>
			)}
			<Field label={t("allergy")} hint={t("allergyNone")} showOptional>
				<WordPicker
					label={t("allergy")}
					common={COMMON_ALLERGENS}
					value={draft.allergies}
					onChange={(allergies) => change({ allergies })}
					otherLabel={t("otherAllergy")}
				/>
			</Field>
		</div>
	);
	if (!isWide) {
		return (
			<div className="flex flex-col gap-5">
				{when}
				{who}
				<MoreFields
					key={String(isMoreOpen)}
					state={state}
					draft={draft}
					onChange={change}
					isOpen={isMoreOpen}
				/>
			</div>
		);
	}
	// 本文の地の上に入力欄を直接並べず、台帳やホームと同じ白い面に分ける
	return (
		<div className="grid items-start gap-x-4 gap-y-5 lg:grid-cols-2">
			<Panel title={t("groupWhen")}>{when}</Panel>
			<div className="flex min-w-0 flex-col gap-5">
				<Panel title={t("groupGuest")}>{who}</Panel>
				<Panel title={t("more")} description={t("moreOptional")}>
					<DetailFields state={state} draft={draft} onChange={change} />
				</Panel>
			</div>
		</div>
	);
}
