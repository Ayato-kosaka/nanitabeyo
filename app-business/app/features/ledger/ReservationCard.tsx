import type { Reservation } from "@shared/domain/ledger/types";
import { Lock } from "lucide-react";
import { memo, type CSSProperties } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import type { UnsentKind } from "../../offline";
import { ledgerMessages } from "./messages";
import { cardClass, nameClass, statusMessages, type VisualStatus } from "./statusStyle";

const UNDERWAY: readonly VisualStatus[] = ["arrived", "late", "seated", "paid"];

/**
 * 予約の札。2 行: 1 行目に «だれが何名»、2 行目に «いつ・どういう状態»。
 * 位置は親が style で渡す。300 枚が並ぶので、変わった札だけを描き直す（memo）。
 */
export const ReservationCard = memo(function ReservationCard({
	reservation,
	status,
	lateMinutes,
	timeLabel,
	seatedLabel,
	tableLabel,
	left,
	top,
	width,
	isSelected,
	isLifted,
	movedFrom,
	unsent,
	onOpen,
}: {
	reservation: Reservation;
	status: VisualStatus;
	lateMinutes: number;
	timeLabel: string;
	/** 実際に着席した時刻。予約の時刻と違うときだけ */
	seatedLabel?: string;
	/** 読み上げと、つなげた卓の札に出す卓の名前 */
	tableLabel: string;
	left?: number;
	top?: number;
	width?: number;
	isSelected?: boolean;
	/** 指で持ち上げている間、元の場所に薄く残す */
	isLifted?: boolean;
	/** ほかの予約に席を譲って動いた札。前にいた卓の名前 */
	movedFrom?: string;
	/** 切れている間の、まだ送っていない札 */
	unsent?: UnsentKind;
	onOpen?: (id: string) => void;
}) {
	const t = useT(ledgerMessages);
	const statusName = useT(statusMessages)(status, { n: lateMinutes });
	// 時刻を過ぎても «遅れ» にしていない訳を札に出す。出さないと、見落としに見える
	const statusText =
		status === "confirmed" && reservation.lateMinutes ? t("lateNotice", { n: reservation.lateMinutes }) : statusName;
	const name = reservation.guestName || t(reservation.source === "walk_in" ? "walkInShort" : "noName");
	const mark = unsent && t(unsent === "new" ? "unsentNew" : "unsentChanged");
	const moved = movedFrom && t("movedFrom", { table: movedFrom });
	const style: CSSProperties = { left, top, width };
	return (
		<button
			type="button"
			// Tab で止まるのは表の 1 か所。予約の間は矢印キーで移る（useCardKeys）
			tabIndex={-1}
			data-card={reservation.id}
			data-status={status}
			aria-label={`${t("cardLabel", {
				name,
				party: reservation.partySize,
				time: timeLabel,
				status: statusText,
				table: tableLabel || t("unassigned"),
			})}${mark ? ` ${mark}` : ""}${moved ? ` ${moved}` : ""}${reservation.allergies.length > 0 ? ` ${t("allergyLabel", { items: reservation.allergies.join("、") })}` : ""}`}
			aria-pressed={isSelected}
			onClick={onOpen && (() => onOpen(reservation.id))}
			style={style}
			className={cx(
				"absolute z-2 h-11 touch-manipulation overflow-clip rounded-s border-[1.5px] px-1.5 text-left whitespace-nowrap select-none [-webkit-touch-callout:none]",
				cardClass[status],
				(isSelected || moved) && "outline-2 -outline-offset-1 outline-ink",
				isLifted && "opacity-35",
			)}>
			{/* 開始が画面の左に隠れても、お名前は見える範囲に残す。着席中の予約は、ほとんどがこの状態になる */}
			<span className={cx("block w-fit max-w-full", UNDERWAY.includes(status) && "sticky left-[104px]")}>
				<span className="flex items-center gap-1 leading-tight">
					{reservation.lockKind !== "none" && status !== "left" && (
						<Lock aria-label={t("locked")} className="size-3 shrink-0" strokeWidth={2.5} />
					)}
					<span className={cx("min-w-0 truncate font-bold", nameClass(status))}>{name}</span>
					<span className="shrink-0">{t("party", { n: reservation.partySize })}</span>
					{reservation.allergies.length > 0 && (
						<span className="min-w-0 shrink-[0.5] truncate rounded-[3px] border border-allergy bg-allergy-bg px-1 text-badge font-bold text-allergy">
							{reservation.allergies.join("・")}
						</span>
					)}
				</span>
				<span className="block truncate text-sub leading-tight">
					{mark && <span className="mr-1.5 rounded-[3px] border border-current px-1 text-badge font-bold">{mark}</span>}
					{seatedLabel ? `${seatedLabel}〜` : timeLabel}
					<span className="ml-2 font-semibold">{moved ?? statusText}</span>
					{tableLabel.includes("+") && <span className="ml-2">{tableLabel}</span>}
				</span>
			</span>
		</button>
	);
});
