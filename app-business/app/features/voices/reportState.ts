import type { RestaurantReportField } from "@shared/api/v1/constants/restaurantReports";
import type { StoreReport } from "@shared/contracts/voices";

/** 修正する画面。店舗名と閉店は、店舗ページから運営に申請する */
export const REPORT_PATHS: Readonly<Record<RestaurantReportField, string>> = {
	name: "page",
	closed: "page",
	opening_hours: "page/hours",
	menu: "menus",
	course: "courses",
};
/** 店舗の回答だけでは完了せず、運営の確認の後に反映する項目 */
export const isReviewed = (field: RestaurantReportField): boolean => field === "name" || field === "closed";

/** 「現在の情報が正しい」と回答した後、同じ項目の連絡を運営も確認する日数（API の operator-reports.ts と同じ） */
export const DISPUTED_DAYS = 90;
const DAY_MS = 86_400_000;

/** 「現在の情報が正しい」と回答した項目について、再び届いた連絡か。この場合は、店舗の回答を待たずに運営も確認する */
export const isReportedAgain = (report: StoreReport, all: readonly StoreReport[]): boolean =>
	all.some(
		({ id, field, answer, answeredMs }) =>
			id !== report.id &&
			field === report.field &&
			answer === "disputed" &&
			answeredMs !== null &&
			answeredMs <= report.createdMs &&
			answeredMs > report.createdMs - DISPUTED_DAYS * DAY_MS,
	);

/** 回答を待つもの、店舗が回答したもの、店舗の回答の前に運営が完了にしたものに分ける */
export const groupReports = (reports: readonly StoreReport[]) => ({
	waiting: reports.filter(({ answer, status }) => answer === null && status === "pending"),
	answered: reports.filter(({ answer }) => answer !== null),
	settled: reports.filter(({ answer, status }) => answer === null && status !== "pending"),
});
