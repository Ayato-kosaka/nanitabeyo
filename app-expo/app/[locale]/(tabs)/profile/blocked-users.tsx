import { router } from "expo-router";
import React, { memo, useCallback, useEffect, useState } from "react";
import { FlatList, RefreshControl, StyleSheet, Text, TouchableOpacity, View } from "react-native";

import { EmptyState } from "@/components/EmptyState";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { ScreenHeader } from "@/components/ScreenHeader";
import { RowDivider } from "@/components/Section";
import { UserAvatar } from "@/components/UserAvatar";
import { type Palette } from "@/constants/Palette";
import { useDialog } from "@/contexts/DialogProvider";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useBlockUser } from "@/features/userBlocks/useBlockUser";
import { useAPICall } from "@/hooks/useAPICall";
import { useCursorPagination } from "@/hooks/useCursorPagination";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";
import type { QueryMeBlockedUsersResponse } from "@shared/api/v1/res";

type BlockedUser = QueryMeBlockedUsersResponse["data"][number];

const nameOf = ({ display_name }: BlockedUser): string => display_name || i18n.t("ReviewComments.noName");

const BlockedUserItem = memo(function BlockedUserItem({
	user,
	onUnblock,
}: {
	user: BlockedUser;
	onUnblock: (user: BlockedUser) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const name = nameOf(user);
	return (
		<View style={styles.item} testID={`blocked-user-${user.id}`}>
			<UserAvatar uri={user.avatarUrls?.sm} size={48} />
			<Text {...localeTextProps(locale, styles.name)} numberOfLines={2}>
				{name}
			</Text>
			<TouchableOpacity
				style={styles.unblockButton}
				onPress={() => onUnblock(user)}
				activeOpacity={0.7}
				hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
				accessibilityRole="button"
				accessibilityLabel={`${name} ${i18n.t("Settings.blockedUsers.unblockButton")}`}
				testID={`blocked-user-unblock-${user.id}`}>
				<Text style={styles.unblockButtonText}>{i18n.t("Settings.blockedUsers.unblockButton")}</Text>
			</TouchableOpacity>
		</View>
	);
});

/** ブロックした利用者の一覧。ここから取り消す（#2403） */
export default function BlockedUsersScreen() {
	const { showDialog } = useDialog();
	const { showSnackbar } = useSnackbar();
	const { callBackend } = useAPICall();
	const { lightImpact } = useHaptics();
	const { colors } = useAppTheme();
	const styles = useThemedStyles(createStyles);
	const { unblockUser } = useBlockUser();

	const { items, error, isLoadingInitial, isLoadingMore, loadInitial, loadMore } = useCursorPagination<
		void,
		BlockedUser
	>(
		useCallback(
			({ cursor }) =>
				callBackend<{ cursor?: string }, QueryMeBlockedUsersResponse>("v1/users/me/blocked-users", {
					method: "GET",
					requestPayload: cursor ? { cursor } : {},
				}),
			[callBackend],
		),
	);
	/** 1 回目の読み込みが終わるまで、0 件の表示を出さない */
	const [hasLoaded, setHasLoaded] = useState(false);
	const [unblockedIds, setUnblockedIds] = useState<ReadonlySet<string>>(new Set());
	const load = useCallback(async () => {
		await loadInitial();
		setUnblockedIds(new Set());
		setHasLoaded(true);
	}, [loadInitial]);
	useEffect(() => {
		void load();
	}, [load]);

	const users = items.filter(({ id }) => !unblockedIds.has(id));

	const handleUnblock = useCallback(
		(user: BlockedUser) => {
			lightImpact();
			showDialog(i18n.t("Settings.blockedUsers.unblockMessage"), {
				title: i18n.t("Settings.blockedUsers.unblockTitle", { name: nameOf(user) }),
				okLabel: i18n.t("Settings.blockedUsers.unblockConfirm"),
				cancelLabel: i18n.t("Common.cancel"),
				errorMessage: i18n.t("Common.error"),
				debugId: "unblock-user",
				onConfirm: async () => {
					await unblockUser(user.id);
					setUnblockedIds((current) => new Set(current).add(user.id));
					showSnackbar(i18n.t("Settings.blockedUsers.unblocked"));
				},
			});
		},
		[lightImpact, showDialog, showSnackbar, unblockUser],
	);

	const isEmpty = users.length === 0;
	return (
		<View style={styles.container}>
			<ScreenHeader
				testID="blocked-users-header"
				title={i18n.t("Settings.blockedUsers.pageTitle")}
				onPressBack={() => {
					lightImpact();
					router.back();
				}}
			/>
			{isEmpty && (!hasLoaded || isLoadingInitial) ? (
				<View style={styles.loading}>
					<LoadingIndicator size="large" />
				</View>
			) : (
				<FlatList
					data={users}
					keyExtractor={({ id }) => id}
					renderItem={({ item }) => <BlockedUserItem user={item} onUnblock={handleUnblock} />}
					ItemSeparatorComponent={RowDivider}
					ListEmptyComponent={
						<EmptyState
							message={i18n.t("Settings.blockedUsers.empty")}
							error={error ? i18n.t("Settings.blockedUsers.loadFailed") : null}
							onRetry={load}
							testID="blocked-users-empty-state"
						/>
					}
					ListFooterComponent={
						isLoadingMore ? (
							<View style={styles.footer}>
								<LoadingIndicator size="small" />
							</View>
						) : error && !isEmpty ? (
							<View style={styles.footer}>
								<Text style={styles.footerText}>{i18n.t("Settings.blockedUsers.loadFailed")}</Text>
								<TouchableOpacity
									style={styles.unblockButton}
									onPress={loadMore}
									hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
									accessibilityRole="button"
									testID="blocked-users-retry-more">
									<Text style={styles.unblockButtonText}>{i18n.t("Common.retry")}</Text>
								</TouchableOpacity>
							</View>
						) : null
					}
					onEndReached={() => {
						if (!error) void loadMore();
					}}
					onEndReachedThreshold={0.5}
					refreshControl={
						<RefreshControl
							refreshing={hasLoaded && isLoadingInitial}
							onRefresh={load}
							colors={[colors.brand]}
							tintColor={colors.brand}
						/>
					}
					contentContainerStyle={[styles.listContent, isEmpty && styles.listContentEmpty]}
					testID="blocked-users-list"
				/>
			)}
		</View>
	);
}

// 行の寸法は「ブロック済みの料理カテゴリ」と揃える
const createStyles = (c: Palette) =>
	StyleSheet.create({
		container: { flex: 1, backgroundColor: c.surface },
		loading: { flex: 1, justifyContent: "center", alignItems: "center" },
		listContent: { paddingBottom: 32 },
		listContentEmpty: { flexGrow: 1, justifyContent: "center" },
		item: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
		name: { flex: 1, fontSize: 16, fontWeight: "500", color: c.textPrimary },
		unblockButton: {
			paddingHorizontal: 16,
			paddingVertical: 8,
			backgroundColor: c.surfaceSubtle,
			borderRadius: 8,
		},
		unblockButtonText: { fontSize: 14, fontWeight: "600", color: c.textPrimary },
		footer: { alignItems: "center", gap: 12, paddingVertical: 20 },
		footerText: { fontSize: 14, color: c.textSecondary },
	});
