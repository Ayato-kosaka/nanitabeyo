import { listingOf, type Listing, type ListingState } from "@shared/domain/menu";
import { getLocale, type Translate } from "../../lib/i18n";
import { formatDateShort } from "../../lib/time";
import type { menuMessages } from "./messages";

type T = Translate<keyof (typeof menuMessages)["ja"]>;

/** 保存すると変わる、公開の状態。hide は、掲載する期間の変更により、公開したままお客様に表示されなくなるもの */
export type ListingChange = "publish" | "unpublish" | "hide";
export function listingChangeOf(
	saved: Listing,
	item: Listing,
	{ serviceDate, canPublish }: { serviceDate: string; canPublish: boolean },
): ListingChange | null {
	const [from, to] = [listingOf(saved, serviceDate), listingOf(item, serviceDate)];
	if (from === to) return null;
	if (to === "unpublished") return "unpublish";
	if (from === "unpublished") return "publish";
	// 本人確認が完了していない店舗の料理は、もともとお客様に表示されない
	return from === "listed" && canPublish ? "hide" : null;
}

/**
 * お客様への表示の見本に添える、公開の状態の説明。保存済みの料理は saved を渡す。
 *
 * 【設計】見本は入力中の内容を示すため、状態が変わる場合は «保存すると» を付ける。保存する前から変わったように書くと、
 * 保存せずに画面を離れ、公開が続く。お客様に表示している料理では null とする
 */
export function listingNote(
	item: Listing,
	{ saved, serviceDate, canPublish }: { saved: Listing | null; serviceDate: string; canPublish: boolean },
	t: T,
): string | null {
	const to = listingOf(item, serviceDate);
	const from = saved && listingOf(saved, serviceDate);
	const date = { date: dateOf(item, to) };
	if (from === null && to === "unpublished") return t("previewListingNew_unpublished");
	if (from === null || from === to) return to === "listed" ? null : t(`previewListing_${to}`, date);
	// 本人確認が完了していない店舗の料理は、公開してもお客様に表示されない。その説明は、画面の上部にある
	if (to === "listed") return canPublish ? t("previewListingTo_listed") : null;
	if (from === "listed" && canPublish) return t(`previewListingTo_${to}`, date);
	if (to === "unpublished") return t("previewListingStill_unpublished");
	return t(to === "upcoming" && canPublish ? "previewListingStill_upcoming" : `previewListing_${to}`, date);
}
const dateOf = ({ listedFrom, listedUntil }: Listing, state: ListingState): string => {
	const value = state === "upcoming" ? listedFrom : state === "ended" ? listedUntil : null;
	return value ? formatDateShort(value, getLocale()) : "";
};
