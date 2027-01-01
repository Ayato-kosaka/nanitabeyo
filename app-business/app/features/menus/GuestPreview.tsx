import { ALLERGEN_WORDS } from "@shared/domain/import/allergens";
import type { GuestDish } from "@shared/domain/dishCards";
import { MENU_LANGUAGES, type MenuItem, type ServingSlot, type TaxToday } from "@shared/domain/menu";
import {
	Bookmark,
	CalendarCheck,
	ChevronLeft,
	ChevronRight,
	Heart,
	Images,
	MoreHorizontal,
	Pause,
	Play,
	Store,
	UtensilsCrossed,
	Volume2,
	X,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { IconButton, Select } from "../../ui";
import { guestDishOf, priceRows, priceTexts } from "./guestView";
import type { DraftMedia, ItemDraft } from "./itemDraft";
import { listingNote } from "./listing";
import { menuMessages } from "./messages";
import { Panel } from "./Panel";
import { pauseOf } from "./serving";
import { slotChoiceOf } from "./slots";
import { money, optionText } from "./text";

/** 写真の上の文字。写真を暗くせず、文字の影だけで読めるようにする（一般向けの一覧と同じ） */
const ON_PHOTO =
	"text-on-fill [text-shadow:0_0_2px_var(--scrim),0_1px_5px_var(--scrim),0_0_8px_var(--scrim),0_0_14px_var(--scrim)]";
/** 管理画面が暗い配色のときも、見本の中は一般向けの画面と同じ配色にする（変えないと写真の上の文字が黒になる） */
const GUEST_COLORS =
	"[--danger:#b91c1c] [--ink-2:#374151] [--ink:#111827] [--on-fill:#ffffff] [--scrim:rgba(17,24,39,0.5)] [--surface:#ffffff]"; // design-ok: 一般向けアプリの配色

/**
 * お客様への表示。入力した内容を、一般向けの一覧の 1 枚と再生画面の形で表示する。
 *
 * 【設計】名前・価格・税込の計算は、一般向けの API と同じ処理（toGuestDish）を通す。見た目だけを
 * この画面で作るため、端末の横幅に比例する大きさ（cqw）で縮小して描く。
 */
export function GuestPreview({
	draft,
	item,
	saved,
	tax,
	serviceDate,
	canPublish,
	pausedSlots,
	hasPriceError,
}: {
	draft: ItemDraft;
	/** 登録済みの料理。登録前は null */
	item: MenuItem | null;
	/** 変更する前の内容。登録前は null */
	saved: ItemDraft | null;
	tax: TaxToday;
	serviceDate: string;
	/** 店舗の本人確認が完了しているか */
	canPublish: boolean;
	/** メニュー全体の提供を停止している時間帯 */
	pausedSlots: readonly ServingSlot[];
	/** 価格に誤り・未入力・未選択があるか。見本には、保存済みの価格を表示している（previewOf） */
	hasPriceError: boolean;
}) {
	const t = useT(menuMessages);
	const { store } = useStore();
	const [language, setLanguage] = useState("ja");
	const [index, setIndex] = useState(0);
	const languages = MENU_LANGUAGES.filter((code) => draft.translations[code]?.name);
	const shownLanguage = languages.some((code) => code === language) ? language : "ja";
	const dish = guestDishOf(draft, { tax, item, language: shownLanguage, pausedSlots });
	const media = draft.media.filter((one) => one.url ?? one.source ?? one.video?.source);
	const current = media[Math.min(index, media.length - 1)];
	const note =
		listingNote(draft, { saved, serviceDate, canPublish }, t) ??
		(pauseOf(draft, pausedSlots).isWhole ? t("previewPaused") : null);
	return (
		<Panel
			title={t("preview")}
			description={t(!hasPriceError ? "previewHint" : saved ? "previewHintSaved" : "previewHintNoPrice")}
			aside={
				languages.length > 0 && (
					<Select
						aria-label={t("previewLanguage")}
						className="w-36"
						options={(["ja", ...languages] as const).map((value) => ({ value, label: t(`lang_${value}`) }))}
						value={shownLanguage as "ja"}
						onChange={setLanguage}
					/>
				)
			}>
			<div className="flex flex-col gap-3">
				{note && <p className="rounded-m bg-surface-2 px-3 py-2 text-note text-ink-2">{note}</p>}
				{media.length === 0 && <p className="text-note text-ink-3">{t("previewNoMedia")}</p>}
				<div className="flex items-start gap-4">
					<figure className="flex w-[34%] max-w-36 shrink-0 flex-col gap-1.5">
						<figcaption className="text-sub font-semibold text-ink-3">{t("previewList")}</figcaption>
						{media.length > 0 ? (
							<Card dish={dish} media={media} />
						) : (
							<div className="flex flex-col border-y border-line py-2 text-note">
								<span className="[overflow-wrap:anywhere]">{dish.name || t("previewName")}</span>
								{priceTexts(dish.price, t).map((text) => (
									<span key={text} className="font-semibold tabular-nums">
										{text}
									</span>
								))}
								<SoldOutText dish={dish} className="text-danger" />
							</div>
						)}
					</figure>
					{/* 幅 820 の 1 列の表示でも、端末の画面より大きくしない */}
					<figure className="flex max-w-[360px] min-w-0 flex-1 flex-col gap-1.5">
						<figcaption className="text-sub font-semibold text-ink-3">{t("previewPlayer")}</figcaption>
						<Player key={current?.key} dish={dish} media={media} current={current} storeName={store.name} />
						{media.length > 1 && (
							<div className="flex items-center justify-between text-note tabular-nums">
								<IconButton
									label={t("previewMediaN", { n: index })}
									disabled={index === 0}
									onClick={() => setIndex(index - 1)}>
									<ChevronLeft aria-hidden className="size-5" />
								</IconButton>
								<span aria-live="polite">
									{Math.min(index, media.length - 1) + 1} / {media.length}
								</span>
								<IconButton
									label={t("previewMediaN", { n: index + 2 })}
									disabled={index >= media.length - 1}
									onClick={() => setIndex(index + 1)}>
									<ChevronRight aria-hidden className="size-5" />
								</IconButton>
							</div>
						)}
					</figure>
				</div>
				<Details dish={dish} />
			</div>
		</Panel>
	);
}

/** 売り切れの表示。ランチだけ・ディナーだけの売り切れは、その時間帯を示す */
function SoldOutText({ dish, className }: { dish: GuestDish; className: string }) {
	const t = useT(menuMessages);
	const [slot] = dish.soldOutSlots;
	if (!dish.isSoldOut && !slot) return null;
	return (
		<span className={cx("font-bold", className)}>
			{t(dish.isSoldOut ? "previewSoldOut" : `previewSoldOut_${slot}`)}
		</span>
	);
}
/** 写真の上に重ねる短い札 */
const TAG = "w-fit rounded-s bg-surface px-[0.4em] [text-shadow:none]";

/** 一方の時間帯だけに提供する料理の、時間帯の名前。両方の価格を並べる料理では、価格の前に時間帯の名前があるため重ねない */
function SlotTag({ dish, className }: { dish: GuestDish; className: string }) {
	const t = useT(menuMessages);
	const slot = slotChoiceOf(dish.servingSlots);
	if (slot === "all" || dish.price.lunch !== null) return null;
	return <span className={cx(TAG, "text-ink", className)}>{t(`serve_${slot}`)}</span>;
}

const srcOf = (media: DraftMedia) => media.url ?? media.source?.url;

/** 一覧の 1 枚。文字は写真の下端だけに置く */
function Card({ dish, media }: { dish: GuestDish; media: readonly DraftMedia[] }) {
	const t = useT(menuMessages);
	const [cover] = media;
	return (
		<div className={cx(GUEST_COLORS, "@container relative aspect-9/16 overflow-hidden rounded-s bg-surface-3")}>
			<Picture media={cover} />
			<div className={cx(ON_PHOTO, "absolute inset-0 flex flex-col justify-between p-[6cqw] text-[length:10.5cqw]")}>
				<div className="flex items-start justify-end text-[length:9cqw] leading-none">
					<span className="flex items-center gap-[0.3em] font-bold tabular-nums">
						{cover.video && <Play aria-hidden className="size-[1.1em] fill-current" />}
						{media.length > 1 && (
							<>
								<Images aria-hidden className="size-[1.2em]" />
								{media.length}
							</>
						)}
					</span>
				</div>
				<div className="flex flex-col leading-snug font-bold">
					<span className="line-clamp-2 text-balance [overflow-wrap:anywhere]">{dish.name || t("previewName")}</span>
					<span className="flex flex-wrap items-center gap-x-[0.4em] tabular-nums">
						{priceTexts(dish.price, t).map((text) => (
							<span key={text} className="inline-block">
								{text}
							</span>
						))}
					</span>
					<SlotTag dish={dish} className="mt-[3cqw] text-[length:8.8cqw]" />
					{!dish.isSoldOut && (
						<SoldOutText dish={dish} className={cx(TAG, "mt-[3cqw] text-[length:8.8cqw] text-danger")} />
					)}
				</div>
			</div>
			{dish.isSoldOut && (
				<span className="absolute inset-0 flex items-center justify-center bg-scrim text-[length:12cqw] font-bold text-on-fill">
					{t("previewSoldOut")}
				</span>
			)}
		</div>
	);
}

function Picture({ media }: { media: DraftMedia }) {
	const src = srcOf(media);
	if (!src) return null;
	return (
		<img
			src={src}
			alt=""
			data-media="dish"
			style={
				!media.url && media.source ? { objectPosition: `${media.source.focal.x}% ${media.source.focal.y}%` } : undefined
			}
			className="absolute inset-0 size-full object-cover"
		/>
	);
}

const ACTIONS = [
	{ key: "actStore", icon: Store },
	{ key: "actLike", icon: Heart },
	{ key: "actSave", icon: Bookmark },
	{ key: "actEaten", icon: UtensilsCrossed },
] as const;

/** 全画面の再生画面。操作のボタンは配置の確認用で、押せない */
function Player({
	dish,
	media,
	current,
	storeName,
}: {
	dish: GuestDish;
	media: readonly DraftMedia[];
	current: DraftMedia | undefined;
	storeName: string;
}) {
	const t = useT(menuMessages);
	const film = useRef<HTMLVideoElement>(null);
	const [isPlaying, setIsPlaying] = useState(false);
	if (!current) {
		return (
			<div className="flex aspect-9/16 items-center justify-center rounded-m bg-surface-2 p-4 text-center text-note text-ink-3">
				{t("previewNoPlayer")}
			</div>
		);
	}
	const videoUrl = current.video?.source?.url;
	return (
		<div className={cx(GUEST_COLORS, "@container relative aspect-9/16 overflow-hidden rounded-m bg-surface-3")}>
			<Picture media={current} />
			{videoUrl && (
				<video
					ref={film}
					src={videoUrl}
					poster={current.url ?? undefined}
					playsInline
					muted
					loop
					onPlay={() => setIsPlaying(true)}
					onPause={() => setIsPlaying(false)}
					className="absolute inset-0 size-full object-cover"
				/>
			)}
			<div aria-hidden className={cx(ON_PHOTO, "absolute inset-0 flex flex-col p-[4.5cqw] text-[length:4.4cqw]")}>
				<div className="flex gap-[1cqw] pb-[4cqw]">
					{media.map((one) => (
						<span
							key={one.key}
							className={cx("h-[1cqw] flex-1 rounded-full bg-on-fill", one.key !== current.key && "opacity-50")}
						/>
					))}
				</div>
				<div className="flex items-start justify-between gap-[3cqw]">
					<div className="min-w-0">
						<p className="line-clamp-2 text-[length:7.6cqw] leading-tight font-bold [overflow-wrap:anywhere]">
							{dish.name || t("previewName")}
						</p>
						<p className="pt-[1cqw] font-bold tabular-nums">
							{priceRows(dish.price, t).map(({ text, hasAmount }) => (
								<span key={text} className="block text-[length:5.4cqw]">
									{text}
									{hasAmount && <span className="text-[length:4.4cqw]">{t("previewTaxIncluded")}</span>}
								</span>
							))}
						</p>
						<p className="flex flex-col gap-[1.5cqw] pt-[2.5cqw]">
							<SlotTag dish={dish} className="text-[length:4.6cqw]" />
							<SoldOutText dish={dish} className={cx(TAG, "text-[length:5.4cqw] text-danger")} />
						</p>
					</div>
					<div className="flex shrink-0 flex-col items-center gap-[4cqw]">
						<X className="size-[7.5cqw]" />
						{current.video && <Volume2 className="size-[6.5cqw]" />}
					</div>
				</div>
				<div className="mt-auto flex items-end justify-between gap-[3cqw]">
					<div className="flex min-w-0 flex-col gap-[2cqw]">
						<span className="flex flex-wrap items-center gap-[1.5cqw] font-bold">
							<span className="line-clamp-1 min-w-0 [overflow-wrap:anywhere]">{storeName}</span>
						</span>
						{dish.description && (
							<p className="line-clamp-2 leading-snug [overflow-wrap:anywhere]">{dish.description}</p>
						)}
					</div>
					<div className="flex shrink-0 flex-col items-center gap-[3.5cqw] text-[length:3.6cqw] font-semibold">
						{ACTIONS.map(({ key, icon: Icon }) => (
							<Action key={key} label={t(key)}>
								<Icon className="size-[7.5cqw]" />
							</Action>
						))}
						<Action label={t("actReserve")}>
							<span className="flex size-[13cqw] items-center justify-center rounded-full bg-brand">
								<CalendarCheck className="size-[7cqw]" />
							</span>
						</Action>
						<MoreHorizontal className="size-[6.5cqw]" />
					</div>
				</div>
			</div>
			{videoUrl && (
				<IconButton
					label={t(isPlaying ? "previewPause" : "previewPlay")}
					onClick={() => void (isPlaying ? film.current?.pause() : film.current?.play())}
					className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full! bg-surface">
					{isPlaying ? (
						<Pause aria-hidden className="size-5 fill-current" />
					) : (
						<Play aria-hidden className="size-5 fill-current" />
					)}
				</IconButton>
			)}
			{!videoUrl && current.video && (
				<Play
					aria-hidden
					className={cx(ON_PHOTO, "absolute top-1/2 left-1/2 size-10 -translate-x-1/2 -translate-y-1/2 fill-current")}
				/>
			)}
		</div>
	);
}
const Action = ({ label, children }: { label: string; children: ReactNode }) => (
	<span className="flex flex-col items-center gap-[0.5cqw] leading-tight">
		{children}
		{label}
	</span>
);

/** 画面の中に収まらない内容（価格の補足・サイズと追加・持ち帰りの価格・アレルギー）。金額が無い料理の補足は、価格の位置に表示している */
function Details({ dish }: { dish: GuestDish }) {
	const t = useT(menuMessages);
	const names = (codes: readonly string[]) =>
		codes.map((code) => ALLERGEN_WORDS.find((word) => word.code === code)?.label ?? code).join("・");
	const { status, contains, mayContain } = dish.allergens;
	const lines = [
		dish.price.amount !== null && dish.price.note,
		dish.options.length > 0 &&
			t("previewOptions", { list: dish.options.map((option) => optionText(option, t)).join(t("unsavedAnd")) }),
		dish.takeoutPrice !== null && t("previewTakeout", { price: money(dish.takeoutPrice) }),
		dish.deliveryPrice !== null && t("previewDelivery", { price: money(dish.deliveryPrice) }),
		status === "unchecked" && t("previewAskAllergy"),
		status === "none" && t("previewNoAllergy"),
		contains.length > 0 && t("previewAllergy", { list: names(contains) }),
		mayContain.length > 0 && t("previewMayContain", { list: names(mayContain) }),
	].filter((line): line is string => Boolean(line));
	return (
		<ul className="flex flex-col gap-0.5 border-t border-line pt-2.5 text-note text-ink-2">
			{lines.map((line) => (
				<li key={line}>{line}</li>
			))}
		</ul>
	);
}
