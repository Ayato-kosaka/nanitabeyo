import { isRewardNoticeKind, type RewardNoticeData } from "@shared/domain/ads/notice";
import { REMINDER_CATEGORY, REMINDER_REPLIES } from "@shared/domain/guestNotice";
import * as Notifications from "expo-notifications";
import { useRootNavigationState, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { noticeHref, readCommentPush, readNoticePush } from "@/features/booking/lib/noticeLink";
import { useLocale } from "@/hooks/useLocale";
import { useLogger } from "@/hooks/useLogger";
import i18n from "@/lib/i18n";

/**
 * #2194 予約のプッシュ通知のタップと、前日の確認の返事。#2280 報酬の通知のタップ。UI を描かず副作用だけを実行する。
 *
 * 【設計】
 * - 返事のボタンはアプリを開いてから送る。閉じたまま送ると、失敗しても本人に伝える画面が無い
 * - 予約・報酬・コメントのほかの通知のタップには何もしない（これまでどおり、アプリが開くだけ）
 * - #2403 コメントの通知は、お知らせの一覧から開く。投稿とレビューは、一覧の応答に入っている
 */
export function BookingNoticeTap() {
	return Platform.OS === "web" ? null : <NativeNoticeTap />;
}

function NativeNoticeTap() {
	const router = useRouter();
	const { locale } = useLocale();
	const { logFrontendEvent } = useLogger();
	const response = Notifications.useLastNotificationResponse();
	const isReady = useRootNavigationState()?.key != null;
	const handled = useRef<string | null>(null);

	useEffect(() => {
		if (!locale) return;
		void Notifications.setNotificationCategoryAsync(
			REMINDER_CATEGORY,
			REMINDER_REPLIES.map((reply) => ({
				identifier: reply,
				buttonTitle: i18n.t(reply === "visit" ? "Booking.visitSubmit" : "Booking.replyCancel"),
				options: { opensAppToForeground: true, isDestructive: reply === "cancel" },
			})),
		).catch(() => undefined);
	}, [locale]);

	useEffect(() => {
		// ルートが出来る前に遷移すると落ちる（#1027）。準備が済むと、この effect がもう一度走る
		if (!response || !isReady || !locale) return;
		const { identifier, content } = response.notification.request;
		const key = `${identifier}|${response.actionIdentifier}`;
		if (handled.current === key) return;
		handled.current = key;
		const { type, kind } = (content.data ?? {}) as Partial<RewardNoticeData>;
		if (type === "rewards" && isRewardNoticeKind(kind)) {
			Notifications.clearLastNotificationResponse();
			logFrontendEvent({ event_name: "reward_notice_opened", error_level: "log", payload: { kind } });
			router.push({ pathname: "/[locale]/rewards", params: { locale } });
			return;
		}
		const commentId = readCommentPush(content.data);
		if (commentId) {
			Notifications.clearLastNotificationResponse();
			logFrontendEvent({ event_name: "comment_notice_opened", error_level: "log", payload: { commentId } });
			router.push({ pathname: "/[locale]/(tabs)/notifications", params: { locale, commentId } });
			return;
		}
		const push = readNoticePush(content.data, response.actionIdentifier);
		if (!push) return;
		// 次に普通に起動したとき、同じ通知の画面をもう一度開かない
		Notifications.clearLastNotificationResponse();
		logFrontendEvent({
			event_name: "booking_notice_opened",
			error_level: "log",
			payload: { kind: push.notice.kind, reply: push.reply },
		});
		router.push(noticeHref(push.notice, locale, push.reply));
	}, [isReady, locale, logFrontendEvent, response, router]);
	return null;
}
