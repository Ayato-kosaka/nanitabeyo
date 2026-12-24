import type { AuditActorKind, AuditCategory, AuditLogEntry } from "@shared/contracts/audit";
import { defineMessages } from "../../lib/i18n";

export const auditMessages = defineMessages(
	{
		title: "操作の履歴",
		lead: "だれが、いつ、何をしたかの記録です。消すことも直すこともできません。",
		category: "何の操作か",
		everything: "すべて",
		who: "だれが",
		anyone: "だれでも",
		store: "店",
		allStores: "全店",
		from: "この日から",
		to: "この日まで",
		onlyDenied: "断られた操作だけ",
		clear: "絞り込みをやめる",
		more: "もっと前を見る",
		empty: "まだ記録がありません",
		emptyBody: "人の招待、役割や設定の変更、端末の登録などをすると、ここに残ります。",
		noMatch: "当てはまる記録がありません",
		noMatchBody: "日付か、操作の種類を変えてみてください。",
		onDevice: "{device} から",
		approved: "{name}さんが許可",
		exportButton: "書き出す",
		exportTitle: "履歴を書き出す",
		exportBody: "表計算で開ける CSV になります。いま選んでいる種類・人・店の絞り込みも効きます。",
		exportReason: "書き出す理由",
		exportReasonHint: "だれが・いつ・なぜ書き出したかも、履歴に残ります。",
		needReason: "理由を入れてください",
		badRange: "終わりの日を、始まりの日より後にしてください",
		exportStart: "CSV を作る",
		exportDone: "{n}件を書き出しました",
	},
	{ title: "Activity log" },
);
export const categoryMessages = defineMessages<AuditCategory>({
	people: "人と役割",
	security: "ログインと端末",
	store: "店の設定",
	menu: "メニューと店ページ",
	money: "お金",
	data: "顧客とデータ",
});
export const actorMessages = defineMessages<AuditActorKind>({
	member: "ログインした人",
	staff: "店の端末の人",
	ai: "AI",
	api_key: "外部のシステム",
	operator: "なに食べよの運営",
	system: "自動",
});
export const resultMessages = defineMessages<Exclude<AuditLogEntry["result"], "ok">>({
	denied: "断りました",
	failed: "失敗しました",
});
