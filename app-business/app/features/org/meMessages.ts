import { defineMessages } from "../../lib/i18n";

export const meMessages = defineMessages({
	login: "ログイン",
	email: "メールアドレス",
	noEmail: "未登録",
	password: "パスワードを変更する",
	// 二段階
	state: "設定状況",
	enrolledAt: "設定した日",
	codesLeft: "復旧コード",
	codesLeftValue: "残り {n}個",
	codesNone: "残りなし",
	codesLow:
		"復旧コードが残り少なくなっています。スマートフォンを紛失するとログインできなくなるため、作り直してください。",
	codesRenew: "復旧コードを作り直す",
	codesTitle: "新しい復旧コード",
	// 入っている端末
	sessions: "ログイン中の端末",
	sessionsHint:
		"心当たりのない端末があれば、ログアウトさせてパスワードも変更してください。その端末に保存済みの台帳は、画面に残ることがあります。",
	thisDevice: "使用中の端末",
	lastSeen: "最終利用 {time}",
	started: "{date} にログイン",
	end: "ログアウト",
	endDone: "{device}をログアウトしました",
	endAll: "すべての端末でログアウトする",
	endAllTitle: "すべての端末でログアウトしますか？",
	endAllBody:
		"この端末を含むすべての端末で、店の画面からログアウトします。ほかの端末に未送信の操作があると、その操作は失われます。",
	unknownDevice: "不明な端末",
	// 会社から抜ける
	companies: "参加している会社",
	leave: "退会する",
	leaveTitle: "{name}から退会しますか？",
	leaveBody: "この会社の台帳が、すぐに見られなくなります。もう一度参加するには、招待が必要です。",
	leaveDone: "{name}から退会しました",
	leaveOwner: "オーナーが自分だけのため、退会できません。先に、ほかの方をオーナーにしてください。",
});
