import { useCallback } from "react";

import { useDialog } from "@/contexts/DialogProvider";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { bumpMyDishesRevision } from "@/features/myDishes/stores/useMyDishesRevisionStore";
import { useAPICall } from "@/hooks/useAPICall";
import { useLogger } from "@/hooks/useLogger";
import { toErrorLogMessage } from "@/lib/errorMessage";
import i18n from "@/lib/i18n";
import { insertReaction } from "@/lib/reactions";
import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import type { UnblockUserResponse } from "@shared/api/v1/res";

/** 取り消しを受け付ける時間。料理カテゴリのブロックと同じ */
export const UNDO_DURATION_MS = 10_000;
/** 表示名の無い利用者に、投稿の API が入れる値。名前として表示しない */
const UNNAMED = "unknown";

type Target = {
	userId: string;
	/** 確認の文に入れる名前。分からない場合は名前を入れない */
	name: string | null;
};

/** 利用者のブロックと取り消し。読み込み済みの一覧からも、その利用者の投稿とレビューを除く（#2403） */
export function useBlockUser() {
	const { showDialog } = useDialog();
	const { showSnackbar } = useSnackbar();
	const { callBackend } = useAPICall();
	const { logFrontendEvent } = useLogger();

	/** 取り消す。失敗したら例外を投げる */
	const unblockUser = useCallback(
		async (userId: string): Promise<void> => {
			try {
				await callBackend<Record<string, never>, UnblockUserResponse>(`v1/users/me/blocked-users/${userId}`, {
					method: "DELETE",
					requestPayload: {},
				});
			} catch (error) {
				logFrontendEvent({
					event_name: "user_unblock_failed",
					error_level: "warn",
					payload: { userId, error: toErrorLogMessage(error) },
				});
				throw error;
			}
			useDishMediaEntriesStore.getState().showUserContent(userId);
			bumpMyDishesRevision();
			logFrontendEvent({ event_name: "user_unblocked", error_level: "log", payload: { userId } });
		},
		[callBackend, logFrontendEvent],
	);

	/** ブロックしたことを伝え、取り消しを受ける */
	const notifyBlocked = useCallback(
		(userId: string) =>
			showSnackbar(i18n.t("UserBlock.done"), {
				action: {
					label: i18n.t("Common.undo"),
					// 後ろの投稿は次へ進んだままなので、取り消せたことを文で伝える
					onPress: () =>
						void unblockUser(userId).then(
							() => showSnackbar(i18n.t("Settings.blockedUsers.unblocked")),
							() => showSnackbar(i18n.t("Common.error")),
						),
				},
				duration: UNDO_DURATION_MS,
			}),
		[showSnackbar, unblockUser],
	);

	/** 確認してからブロックする。`onBlocked` は、読み込み済みの一覧から除いた直後に呼ぶ */
	const confirmBlock = useCallback(
		({ userId, name }: Target, onBlocked: () => void) => {
			const finish = () => {
				useDishMediaEntriesStore.getState().hideUserContent(userId);
				bumpMyDishesRevision();
				onBlocked();
				logFrontendEvent({ event_name: "user_blocked", error_level: "log", payload: { userId } });
			};
			showDialog(i18n.t("UserBlock.message"), {
				title: name && name !== UNNAMED ? i18n.t("UserBlock.title", { name }) : i18n.t("UserBlock.titleWithoutName"),
				okLabel: i18n.t("UserBlock.confirm"),
				cancelLabel: i18n.t("Common.cancel"),
				errorMessage: i18n.t("Common.error"),
				debugId: "block-user",
				onConfirm: async () => {
					try {
						await insertReaction({ target_type: "users", target_id: userId, action_type: "block" });
					} catch (error) {
						// 1 回目が届いた後に応答だけ失われると、再試行は一意制約に当たる。ブロックは済んでいる
						if (/duplicate key/i.test(toErrorLogMessage(error))) return finish();
						logFrontendEvent({
							event_name: "user_block_failed",
							error_level: "warn",
							payload: { userId, error: toErrorLogMessage(error) },
						});
						// 確認の画面を閉じずに、失敗を表示する
						throw error;
					}
					finish();
				},
			});
		},
		[logFrontendEvent, showDialog],
	);

	return { confirmBlock, notifyBlocked, unblockUser };
}
