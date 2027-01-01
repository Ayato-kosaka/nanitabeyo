import { useRouter } from "expo-router";
import { useCallback, useState } from "react";

import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";
import { getRemoteConfig } from "@/lib/remoteConfig";
import { selectEntryByReviewId, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import type { NotificationItem } from "@shared/api/v1/res";

type CommentTarget = { reviewId: string; focusCommentId: string };

/** コメントと返信の通知から、そのコメントを開く（#2403） */
export function useCommentNotice() {
	const router = useRouter();
	const { locale } = useLocale();
	const { showSnackbar } = useSnackbar();
	/** 写真の無いレビューには、開く投稿が無い。お知らせの画面の上にコメントを開く */
	const [sheetTarget, setSheetTarget] = useState<CommentTarget | null>(null);

	const openCommentNotice = useCallback(
		({ notification, reviewComment, dishMediaEntries: post }: NotificationItem) => {
			const isPublic = getRemoteConfig()?.v1_review_comments_enabled === "true";
			// 削除・非公開・ブロックのどれかに当たると、応答に含まれない
			if (!reviewComment || !isPublic) {
				showSnackbar(i18n.t("ReviewComments.unavailable"));
				return;
			}
			const reviewId = reviewComment.dishReviewId;
			const commentId = notification.target_id;
			const store = useDishMediaEntriesStore.getState();
			if (post && post.dish_media.deleted_at == null) store.upsertDishMediaEntries([post]);
			const shown = selectEntryByReviewId(reviewId)(useDishMediaEntriesStore.getState());
			if (!shown || shown.dish_media.deleted_at != null) {
				setSheetTarget({ reviewId, focusCommentId: commentId });
				return;
			}
			store.updateReviewIdsByKey("notification", () => [reviewId]);
			router.push({
				pathname: "/[locale]/(tabs)/notifications/feed",
				params: { locale, idType: "dish_reviews", commentId },
			});
		},
		[locale, router, showSnackbar],
	);
	return { openCommentNotice, sheetTarget, closeSheet: useCallback(() => setSheetTarget(null), []) };
}
