import { defineMessages } from "../../lib/i18n";

export const meMessages = defineMessages({
	login: "ログイン",
	email: "メール",
	noEmail: "未登録",
	password: "パスワードを変更する",
	// 二段階
	state: "設定状況",
	enrolledAt: "設定日",
	codesLeft: "復旧コード",
	codesLeftValue: "残り {n}個",
	codesNone: "残りなし",
	codesLow:
		"復旧コードが残り少なくなっています。スマートフォンを紛失するとログインできなくなるため、再発行してください。",
	codesRenew: "復旧コードを再発行する",
	codesTitle: "新しい復旧コード",
	// 入っている端末
	sessions: "ログイン中の端末",
	sessionsHint:
		"心当たりのない端末があれば、ログアウトさせてパスワードも変更してください。その端末に保存済みの台帳は、端末が次に接続したときに削除されます。",
	thisDevice: "使用中の端末",
	lastSeen: "最終利用 {time}",
	started: "{date} にログイン",
	end: "ログアウト",
	endDone: "{device}をログアウトしました",
	endAll: "すべての端末でログアウトする",
	endAllTitle: "すべての端末でログアウトしますか？",
	endAllBody:
		"この端末を含むすべての端末で、店舗の画面からログアウトします。ほかの端末に未送信の操作があると、その操作は失われます。",
	unknownDevice: "不明な端末",
	// 会社から抜ける
	companies: "参加している会社",
	leave: "退会する",
	leaveTitle: "{name}から退会しますか？",
	leaveBody: "この会社の台帳を、直ちに表示できなくなります。再度参加するには、招待が必要です。",
	leaveDone: "{name}から退会しました",
	leaveOwner: "オーナーがご自身のみのため、退会できません。先に、ほかの担当者をオーナーに設定してください。",
});
