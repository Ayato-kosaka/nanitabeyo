import type { AuditActorKind, AuditCategory, AuditLogEntry } from "@shared/contracts/audit";
import { defineMessages } from "../../lib/i18n";

export const auditMessages = defineMessages(
	{
		title: "操作履歴",
		lead: "誰が、いつ、何をしたかの記録です。変更や削除はできません。",
		category: "操作の種類",
		everything: "すべて",
		who: "操作した人",
		anyone: "すべて",
		store: "店",
		allStores: "全店",
		from: "開始日",
		to: "終了日",
		onlyDenied: "権限がなく実行されなかった操作のみ",
		clear: "絞り込みを解除する",
		more: "さらに表示する",
		empty: "操作の記録はまだありません",
		emptyBody: "メンバーの招待や、設定の変更、端末の登録などが記録されます。",
		noMatch: "該当する記録がありません",
		noMatchBody: "終了日か、操作の種類を変更してください。",
		onDevice: "{device} から",
		approved: "{name}さんが承認",
		exportButton: "書き出す",
		exportTitle: "操作履歴を書き出す",
		exportBody: "表計算ソフトで開ける CSV ファイルを作成します。画面で選んだ条件が適用されます。",
		exportReason: "書き出す理由",
		exportReasonHint: "書き出した人・日時・理由も、操作履歴に残ります。",
		needReason: "理由を入力してください",
		badRange: "終了日は、開始日より後の日付にしてください",
		exportStart: "CSV を作成する",
		exportDone: "{n}件を書き出しました",
	},
	{ title: "Activity log" },
);
export const categoryMessages = defineMessages<AuditCategory>({
	people: "メンバーと役割",
	security: "ログインと端末",
	store: "店の設定",
	menu: "メニューと店ページ",
	money: "お金",
	data: "顧客とデータ",
});
export const actorMessages = defineMessages<AuditActorKind>({
	member: "メンバー",
	staff: "店の端末",
	ai: "AI",
	api_key: "外部のシステム",
	operator: "なに食べよ運営",
	system: "自動",
});
export const resultMessages = defineMessages<Exclude<AuditLogEntry["result"], "ok">>({
	denied: "権限なし",
	failed: "失敗",
});
