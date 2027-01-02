import type { AiScope } from "@shared/domain/aiAccess";
import { defineMessages } from "../../lib/i18n";

/** 許可する操作の名称と、その範囲で AI サービスができること */
export const scopeMessages = defineMessages<AiScope>(
	{
		"reservations:read": "予約の確認",
		"reservations:write": "予約の登録・変更・キャンセル",
		"guests:contact": "お客様の連絡先・アレルギー・メモの閲覧",
	},
	{
		"reservations:read": "View reservations",
		"reservations:write": "Create, change and cancel reservations",
		"guests:contact": "View guest contacts, allergies and notes",
	},
);
export const scopeHintMessages = defineMessages<AiScope>(
	{
		"reservations:read": "当日の予約・空席・お客様の氏名と来店回数",
		"reservations:write": "予約台帳に反映され、お客様への通知も送信されます",
		"guests:contact": "必要な場合だけ選択してください。閲覧は操作の記録に残ります",
	},
	{
		"reservations:read": "Today's reservations, availability, guest names and visit counts",
		"reservations:write": "Changes are saved to the ledger and guests are notified",
		"guests:contact": "Select only if needed. Every view is recorded",
	},
);

export const aiAccessMessages = defineMessages(
	{
		title: "AI サービスとの接続",
		lead: "ChatGPT・Claude などの AI サービスから、予約の確認・登録・変更ができます。",
		addTitle: "接続の追加",
		addBody:
			"AI サービスの設定画面で、外部サービスとの接続（コネクタ）の追加を選択し、次の URL を登録してください。続いて表示される画面で、許可する店舗と操作を選択します。",
		addNeedsRole: "接続を追加できるのは、店長・本部管理者・オーナーの役割の方です。",
		guestTitle: "お客様向けの URL",
		guestBody:
			"お客様が、AI サービスから空席の検索とネット予約を行うための URL です。公開中の店舗情報と、お客様本人の予約だけを扱います。",
		notProvided: "この環境では、AI サービスとの接続を提供していません。",
		listTitle: "接続中の AI サービス",
		listHint: "操作できる範囲は、接続した担当者の権限と、許可した操作に限られます。",
		none: "接続中の AI サービスはありません",
		noneBody: "接続すると、ここで利用の状況を確認し、解除できます。",
		demoBody: "見本の店舗では、AI サービスとの接続は利用できません。",
		verified: "提供元を確認済み",
		member: "担当者",
		mine: "{name}（本人）",
		scopes: "許可した操作",
		lastUsed: "最終利用",
		notUsed: "利用なし",
		expires: "有効期限",
		disconnect: "接続を解除",
		disconnectTitle: "「{name}」との接続を解除しますか",
		disconnectBody: "この AI サービスから、予約の確認と変更ができなくなります。登録済みの予約は変わりません。",
		disconnectOthers: "この接続を使用しているほかの {n} 店舗でも、利用できなくなります。",
		disconnected: "接続を解除しました",

		consentTitle: "「{name}」の接続を許可しますか",
		consentLead: "許可すると、この AI サービスが、あなたの権限の範囲で予約台帳を操作できます。",
		provider: "提供元",
		providerUnknown: "確認できません（名称は自己申告です）",
		providerUnknownLine: "提供元は確認できていません。名称は自己申告です",
		returnTo: "接続後の移動先",
		returnToLocal: "この端末のアプリ（{host}）",
		unverified: "当社が提供元を確認していないサービスです",
		unverifiedBody: "ご自身で開始した接続でない場合は、許可しないでください。",
		stores: "操作できる店舗",
		storesOneCompany: "1 回の接続で選択できるのは、同じ会社の店舗だけです。",
		noStore: "接続できる店舗がありません",
		noStoreBody: "接続には、店長・本部管理者・オーナーの役割が必要です。店舗の管理者に依頼してください。",
		scopesToAllow: "許可する操作",
		allow: "許可する",
		deny: "許可しない",
		chooseStore: "操作できる店舗を選択してください",
		chooseScope: "許可する操作を選択してください",
		dataNotice:
			"お客様の氏名と予約の内容が、この AI サービスに送信されます。設定の変更・予約の削除・返金は、AI サービスからは行えません。",
		revokeNotice: "接続は、店舗の設定の「AI サービスとの接続」からいつでも解除できます。",
		consentGoneTitle: "接続の要求が見つかりません",
		consentGone: "有効期限が切れたか、回答済みです。AI サービスの画面から、接続を再度開始してください。",
		returning: "AI サービスの画面に戻ります",
	},
	{
		title: "AI service connections",
		lead: "View, create and change reservations from AI services such as ChatGPT and Claude.",
		addTitle: "Add a connection",
		addBody:
			"In the AI service's settings, add a custom connector with the URL below. You will then choose which stores and actions to allow.",
		listTitle: "Connected AI services",
		none: "No connected AI services",
		disconnect: "Disconnect",
		disconnected: "Disconnected",
		consentTitle: 'Allow "{name}" to connect?',
		consentLead: "This AI service will be able to operate the reservation ledger within your permissions.",
		stores: "Stores",
		scopesToAllow: "Actions",
		allow: "Allow",
		deny: "Don't allow",
	},
);
