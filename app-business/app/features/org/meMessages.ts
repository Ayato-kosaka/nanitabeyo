import { defineMessages } from "../../lib/i18n";

export const meMessages = defineMessages({
	login: "ログイン",
	email: "メール",
	noEmail: "登録なし",
	password: "パスワードを変える",
	// 二段階
	state: "いまの状態",
	enrolledAt: "設定した日",
	codesLeft: "復旧コード",
	codesLeftValue: "残り {n}個",
	codesNone: "残っていません",
	codesLow: "復旧コードが残り少なくなっています。スマホをなくすと入れなくなるので、作り直してください。",
	codesRenew: "復旧コードを作り直す",
	codesTitle: "新しい復旧コード",
	// 入っている端末
	sessions: "ログイン中の端末",
	sessionsHint: "知らない端末があれば切って、パスワードも変えてください。",
	thisDevice: "この端末",
	lastSeen: "最後に使った {time}",
	started: "{date} から",
	end: "切る",
	endDone: "{device}のログインを切りました",
	endAll: "すべての端末でログアウトする",
	endAllTitle: "すべての端末でログアウトしますか？",
	endAllBody:
		"この端末も含めて、店の画面からすべてログアウトします。ほかの端末にまだ送れていない操作があると、その操作は消えます。",
	unknownDevice: "名前の分からない端末",
	// 会社から抜ける
	companies: "入っている会社",
	leave: "抜ける",
	leaveTitle: "{name}から抜けますか？",
	leaveBody: "この会社の店の台帳が、すぐに見られなくなります。もう一度入るには、招待し直してもらいます。",
	leaveDone: "{name}から抜けました",
	leaveOwner: "オーナーがあなただけなので、抜けられません。先に、ほかの人をオーナーにしてください。",
});
