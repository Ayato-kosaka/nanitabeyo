import { useRouter } from "expo-router";
import { X } from "lucide-react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
	Keyboard,
	KeyboardAvoidingView,
	Modal,
	Platform,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TouchableOpacity,
	useWindowDimensions,
	View,
	type TextInput,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { LoadingIndicator } from "@/components/LoadingIndicator";
import { PrimaryButton } from "@/components/PrimaryButton";
import type { Palette } from "@/constants/Palette";
import { useAuth } from "@/contexts/AuthProvider";
import { DialogProvider, useDialog } from "@/contexts/DialogProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { ReportContentSheet } from "@/features/dishMedia/components/ReportContentSheet";
import { localeTextProps, withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import { UNDO_DURATION_MS, useBlockUser } from "@/features/userBlocks/useBlockUser";
import { useLocale } from "@/hooks/useLocale";
import { useLoginHref } from "@/hooks/useLoginHref";
import { useLogger } from "@/hooks/useLogger";
import { useSheetBottomPadding } from "@/hooks/useSheetBottomPadding";
import { isGuestUser } from "@/lib/authGuest";
import { toErrorLogMessage } from "@/lib/errorMessage";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";
import { selectReviewByReviewId, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import type { DishReviewComment } from "@shared/api/v1/res";
import { useCommentComposer } from "../hooks/useCommentComposer";
import { useReviewComments } from "../hooks/useReviewComments";
import { nameOf, toCommentRows } from "../threads";
import { CommentComposer } from "./CommentComposer";
import { CommentedReview } from "./CommentedReview";
import { CommentItem, MissingComment, SHEET_PADDING } from "./CommentItem";
import { CommentMenu, type CommentMenuActions } from "./CommentMenu";

/** 画面の高さに対する割合。後ろの写真が見える高さに保つ */
const HEIGHT_RATIO = 0.75;
/** この距離まで近づいたら、続きを読み込む */
const LOAD_MORE_WITHIN = 600;
/** 探したコメントの上に、前の行が見える余白 */
const REVEAL_OFFSET = 56;
const NOTICE_MS = 4_000;

interface ReviewCommentsSheetProps {
	visible: boolean;
	reviewId: string;
	/** 後ろに表示している投稿。投稿者をブロックすると一緒に消えるため、画面を閉じる */
	postId?: string | null;
	/** お知らせから開いたコメント。見つかるまで読み込み、その位置を表示する */
	focusCommentId?: string | null;
	onClose: () => void;
}

/** レビューへのコメントを読み書きする画面（#2403） */
export function ReviewCommentsSheet({ visible, onClose, ...rest }: ReviewCommentsSheetProps) {
	/** Android の戻るキー。開いている確認やメニューから順に閉じる */
	const back = useRef<(() => boolean) | null>(null);
	return (
		<Modal
			visible={visible}
			transparent
			animationType="slide"
			onRequestClose={() => {
				if (!back.current?.()) onClose();
			}}
			accessibilityViewIsModal>
			<DialogProvider isInModal>
				<CommentsPanel {...rest} back={back} onClose={onClose} />
			</DialogProvider>
		</Modal>
	);
}

type Menu = { title: string; actions: CommentMenuActions };
type ReportTarget = { type: "dish_reviews" | "dish_review_comments"; id: string; name: string };
type Notice = { text: string; undo?: () => Promise<void> };

function CommentsPanel({
	reviewId,
	postId = null,
	focusCommentId = null,
	back,
	onClose,
}: Omit<ReviewCommentsSheetProps, "visible"> & { back: React.RefObject<(() => boolean) | null> }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { locale } = useLocale();
	const { height } = useWindowDimensions();
	const insets = useSafeAreaInsets();
	const paddingBottom = useSheetBottomPadding(12);
	const router = useRouter();
	const loginHref = useLoginHref();
	const { user } = useAuth();
	const isGuest = isGuestUser(user);
	const { logFrontendEvent } = useLogger();
	const { confirm, handleBack } = useDialog();
	const { confirmBlock, notifyBlocked, unblockUser } = useBlockUser();

	const review = useDishMediaEntriesStore(selectReviewByReviewId(reviewId));
	const list = useReviewComments(reviewId);
	const { comments, loadMore, loadUntil, remove, setAuthorHidden } = list;
	const rows = toCommentRows(comments);

	const [menu, setMenu] = useState<Menu | null>(null);
	const [report, setReport] = useState<ReportTarget | null>(null);
	const [notice, setNotice] = useState<Notice | null>(null);
	useEffect(() => {
		if (!notice) return;
		const timer = setTimeout(() => setNotice(null), notice.undo ? UNDO_DURATION_MS : NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notice]);

	useEffect(() => {
		back.current = () => {
			if (handleBack()) return true;
			if (!menu) return false;
			setMenu(null);
			return true;
		};
		return () => {
			back.current = null;
		};
	}, [back, handleBack, menu]);

	// ---- 特定のコメントの位置を表示する ----
	const scroll = useRef<ScrollView>(null);
	const tops = useRef(new Map<string, number>());
	/** まだ表示していないコメント。行の高さは描画の後に決まるため、決まるまで待つ */
	const revealing = useRef<string | null>(null);
	const [focusedId, setFocusedId] = useState<string | null>(null);
	const scrollToRevealing = useCallback(() => {
		const top = revealing.current === null ? undefined : tops.current.get(revealing.current);
		if (top !== undefined) scroll.current?.scrollTo({ y: Math.max(0, top - REVEAL_OFFSET), animated: false });
	}, []);
	const reveal = useCallback(
		(commentId: string) => {
			revealing.current = commentId;
			setFocusedId(commentId);
			scrollToRevealing();
		},
		[scrollToRevealing],
	);
	const revealFocused = useCallback(async () => {
		if (!focusCommentId) return;
		const isFound = await loadUntil(focusCommentId);
		if (isFound) reveal(focusCommentId);
		else if (isFound === false) setNotice({ text: i18n.t("ReviewComments.unavailable") });
	}, [focusCommentId, loadUntil, reveal]);
	useEffect(() => {
		void revealFocused();
	}, [revealFocused]);

	// ---- 入力 ----
	const input = useRef<TextInput>(null);
	const composer = useCommentComposer({
		userId: user?.id ?? "",
		reviewId,
		send: list.send,
		onSent: useCallback((comment: DishReviewComment) => reveal(comment.id), [reveal]),
	});
	const handleLogin = () => {
		// Modal を開いたまま遷移すると、ログインの画面が背面に隠れる
		onClose();
		router.push(loginHref);
	};
	const handleReply = (comment: DishReviewComment) => {
		if (isGuest) return handleLogin();
		composer.setReplyTo({ id: comment.id, name: nameOf(comment) });
		input.current?.focus();
	};

	// ---- 通報・ブロック・削除 ----
	const handleBlock = (userId: string, name: string | null) =>
		confirmBlock({ userId, name }, () => {
			const hidden = useDishMediaEntriesStore.getState().hiddenByUserId[userId];
			if (hidden?.reviews[reviewId] || (postId && hidden?.entries[postId])) {
				onClose();
				notifyBlocked(userId);
				return;
			}
			setAuthorHidden(userId, true);
			setNotice({
				text: i18n.t("UserBlock.done"),
				undo: async () => {
					await unblockUser(userId);
					setAuthorHidden(userId, false);
				},
			});
		});
	const handleUndo = async (undo: () => Promise<void>) => {
		setNotice(null);
		try {
			await undo();
		} catch {
			setNotice({ text: i18n.t("Common.error") });
		}
	};

	const handleDelete = async (comment: DishReviewComment) => {
		const isAccepted = await confirm({
			title: i18n.t("ReviewComments.deleteTitle"),
			message: i18n.t("ReviewComments.deleteMessage"),
			confirmLabel: i18n.t("ReviewComments.delete"),
			cancelLabel: i18n.t("Common.cancel"),
		});
		if (!isAccepted) return;
		try {
			await remove(comment.id);
			if (composer.replyTo?.id === comment.id) composer.setReplyTo(null);
			setNotice({ text: i18n.t("ReviewComments.deleted") });
		} catch (error) {
			logFrontendEvent({
				event_name: "review_comment_delete_failed",
				error_level: "warn",
				payload: { reviewId, commentId: comment.id, error: toErrorLogMessage(error) },
			});
			setNotice({ text: i18n.t("ReviewComments.errors.deleteFailed") });
		}
	};

	const openMenu = (next: Menu) => {
		Keyboard.dismiss();
		setMenu(next);
	};
	const openCommentMenu = (comment: DishReviewComment) => {
		const { id, author, isMine } = comment;
		const name: string = nameOf(comment) ?? i18n.t("ReviewComments.noName");
		openMenu({
			title: i18n.t("ReviewComments.menuTitle"),
			actions: isMine
				? { onDelete: () => void handleDelete(comment) }
				: {
						report: {
							label: i18n.t("Report.commentTitle"),
							onPress: () => setReport({ type: "dish_review_comments", id, name }),
						},
						onBlock: author ? () => handleBlock(author.id, author.display_name || null) : undefined,
					},
		});
	};
	const openReviewMenu = () => {
		if (!review) return;
		const { id, username, user_id: authorId } = review;
		openMenu({
			title: i18n.t("ReviewComments.reviewMenuTitle"),
			actions: {
				report: {
					label: i18n.t("Report.reviewTitle"),
					onPress: () => setReport({ type: "dish_reviews", id, name: username }),
				},
				// 外部から取り込んだレビューには、ブロックする相手がいない
				onBlock: authorId ? () => handleBlock(authorId, username || null) : undefined,
			},
		});
	};
	const isOwnReview = !!review && (review.isMine || review.user_id === user?.id);

	const isFirstPage = comments.length === 0;
	const isReviewGone = list.error?.status === 404;
	const loadError = isReviewGone
		? i18n.t("ReviewComments.reviewGone")
		: list.error?.code === "network_error"
			? i18n.t("Common.errors.network")
			: i18n.t("ReviewComments.errors.loadFailed");

	return (
		<>
			<KeyboardAvoidingView style={styles.backdrop} behavior={Platform.select({ ios: "padding", android: "height" })}>
				<Pressable
					style={StyleSheet.absoluteFill}
					onPress={onClose}
					accessibilityElementsHidden
					importantForAccessibility="no-hide-descendants"
					testID="review-comments-backdrop"
				/>
				<View
					{...withWritingDirection(isRtlLocale(locale) ? "rtl" : "ltr", [
						styles.sheet,
						// キーボードが出ている間は縮み、ステータスバーには重ならない
						{ height: height * HEIGHT_RATIO, marginTop: insets.top + 8 },
					])}
					testID="review-comments-sheet">
					<View style={styles.titleRow}>
						<Text {...localeTextProps(locale, styles.title)} accessibilityRole="header">
							{i18n.t("ReviewComments.title")}
						</Text>
						<TouchableOpacity
							onPress={onClose}
							hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
							accessibilityRole="button"
							accessibilityLabel={i18n.t("Common.close")}
							testID="review-comments-close">
							<X size={20} color={colors.textSecondary} />
						</TouchableOpacity>
					</View>

					<ScrollView
						ref={scroll}
						style={styles.list}
						contentContainerStyle={styles.listContent}
						keyboardShouldPersistTaps="handled"
						onContentSizeChange={scrollToRevealing}
						onScrollBeginDrag={() => {
							revealing.current = null;
						}}
						scrollEventThrottle={100}
						onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
							const rest = contentSize.height - layoutMeasurement.height - contentOffset.y;
							if (rest < LOAD_MORE_WITHIN && !list.isComplete && !list.error) void loadMore();
						}}
						testID="review-comments-list">
						{review && !isReviewGone ? (
							<CommentedReview review={review} onMore={isOwnReview ? null : openReviewMenu} />
						) : null}
						{rows.map((row) =>
							row.kind === "missing" ? (
								<MissingComment key={`missing-${row.id}`} />
							) : (
								<View
									key={row.comment.id}
									onLayout={({ nativeEvent }) => {
										tops.current.set(row.comment.id, nativeEvent.layout.y);
										if (revealing.current === row.comment.id) scrollToRevealing();
									}}>
									<CommentItem
										comment={row.comment}
										isReply={row.isReply}
										replyToName={row.replyToName}
										isFocused={row.comment.id === focusedId}
										onReply={() => handleReply(row.comment)}
										onMore={() => openCommentMenu(row.comment)}
									/>
								</View>
							),
						)}
						{list.error ? (
							<View style={[styles.state, isFirstPage && styles.stateAlone]} testID="review-comments-error">
								<Text style={styles.stateText}>{loadError}</Text>
								{isReviewGone ? null : (
									<TouchableOpacity
										style={styles.retry}
										onPress={() => void (focusCommentId && !focusedId ? revealFocused() : loadMore())}
										accessibilityRole="button"
										testID="review-comments-retry">
										<Text style={styles.retryText}>{i18n.t("Common.retry")}</Text>
									</TouchableOpacity>
								)}
							</View>
						) : !list.isComplete ? (
							<View style={[styles.state, isFirstPage && styles.stateAlone]} testID="review-comments-loading">
								<LoadingIndicator size="small" />
							</View>
						) : isFirstPage ? (
							<View style={[styles.state, styles.stateAlone]} testID="review-comments-empty">
								<Text style={styles.stateText}>{i18n.t("ReviewComments.empty")}</Text>
							</View>
						) : null}
					</ScrollView>

					{notice ? (
						<View style={styles.notice} accessibilityLiveRegion="polite" testID="review-comments-notice">
							<Text {...localeTextProps(locale, styles.noticeText)}>{notice.text}</Text>
							{notice.undo ? (
								<TouchableOpacity
									onPress={() => void (notice.undo && handleUndo(notice.undo))}
									hitSlop={{ top: 14, bottom: 14, left: 14, right: 14 }}
									accessibilityRole="button"
									testID="review-comments-undo">
									<Text style={styles.noticeAction}>{i18n.t("Common.undo")}</Text>
								</TouchableOpacity>
							) : null}
						</View>
					) : null}

					{isReviewGone ? (
						<View style={{ paddingBottom }} />
					) : (
						<View style={[styles.composer, { paddingBottom }]}>
							{isGuest ? (
								<PrimaryButton
									label={i18n.t("ReviewComments.login")}
									onPress={handleLogin}
									style={styles.login}
									testID="review-comments-login"
								/>
							) : (
								<CommentComposer ref={input} composer={composer} />
							)}
						</View>
					)}
				</View>
			</KeyboardAvoidingView>

			{menu ? <CommentMenu {...menu} onClose={() => setMenu(null)} /> : null}
			<ReportContentSheet
				visible={report !== null}
				targetType={report?.type ?? "dish_review_comments"}
				targetId={report?.id ?? ""}
				targetLabel={report?.name ?? ""}
				onClose={() => setReport(null)}
				onLeave={onClose}
			/>
		</>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.5)" },
		sheet: {
			flexShrink: 1,
			paddingTop: 16,
			borderTopLeftRadius: 16,
			borderTopRightRadius: 16,
			backgroundColor: c.surface,
		},
		titleRow: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			paddingHorizontal: SHEET_PADDING,
			paddingBottom: 12,
		},
		title: { flex: 1, fontSize: 17, fontWeight: "700", color: c.textPrimaryAlt },
		list: { flex: 1 },
		listContent: { flexGrow: 1, paddingBottom: 12 },
		state: { alignItems: "center", gap: 12, paddingHorizontal: SHEET_PADDING, paddingVertical: 16 },
		stateAlone: { flexGrow: 1, justifyContent: "center" },
		stateText: { fontSize: 14, lineHeight: 20, textAlign: "center", color: c.textSecondary },
		retry: {
			justifyContent: "center",
			minHeight: 44,
			paddingHorizontal: 20,
			borderRadius: 12,
			backgroundColor: c.surfaceMuted,
		},
		retryText: { fontSize: 14, fontWeight: "600", color: c.textSecondaryStrong },
		notice: {
			flexDirection: "row",
			alignItems: "center",
			gap: 16,
			paddingHorizontal: SHEET_PADDING,
			paddingVertical: 12,
			backgroundColor: c.inverseSurface,
		},
		noticeText: { flex: 1, fontSize: 14, lineHeight: 20, color: c.onInverseSurface },
		noticeAction: { fontSize: 14, fontWeight: "700", color: c.onInverseSurface, textDecorationLine: "underline" },
		composer: { borderTopWidth: 1, borderTopColor: c.borderMuted },
		login: { marginTop: 10, marginHorizontal: SHEET_PADDING },
	});
