import React, { useMemo } from "react";
import { View, Text, StyleSheet, TouchableOpacity } from "react-native";
import { Image } from "expo-image";
import { ChevronRight } from "lucide-react-native";
import { Ionicons } from "@expo/vector-icons";
import { Section } from "@/components/Section";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { PrimaryButton } from "@/components/PrimaryButton";
import i18n from "@/lib/i18n";
import { GetUserProfileResponse } from "@shared/api/v1/res";
import { getCacheKeyForImage } from "@/lib/image";

/**
 * マイページ上部のプロフィール要約。
 *
 * #1402 【設計】以下を落とした。
 * - **設定への歯車ボタン**: 独立した設定画面が無くなり、この直下が設定項目そのものになったため。
 * - **isOwnProfile / isFollowing / onFollow / onMessage / onBack / onShare**:
 *   このアプリに他ユーザーのプロフィールを開く導線が存在せず（#1402 で調査済み）、
 *   `isOwnProfile` は呼び出し側で `useMemo(() => true)` と書かれた定数だった。
 *   フォロー・メッセージのボタンは到達不能なコードだったので消してある。
 * - **onLayout**: collapsible-tabs へヘッダー高さを渡すためのものだった（タブごと廃止）。
 *
 * #2334 ログインしている人には、写真・名前・編集を 1 行で出す。この画面は «自分の記録と予約を探す» 画面なので、
 * 下の行を最初の画面に入れる。行のどこを押しても編集の画面へ移る。
 * ログインしていない人には、案内とログインのボタンを出す。
 */
interface ProfileHeaderProps {
	profile: GetUserProfileResponse;
	isGuest?: boolean;
	onEditProfile?: () => void;
	onLogin?: () => void;
}

export function ProfileHeader({ profile, isGuest = false, onEditProfile, onLogin }: ProfileHeaderProps) {
	// #1509 テーマ切替はこの画面（マイページ）から行うので、見出しが読めなくならないよう色だけ追従させる
	const { colors } = useAppTheme();
	const styles = useThemedStyles(createStyles);
	const avatarUrl = useMemo(() => profile.avatarUrls?.md, [profile]);

	if (!isGuest) {
		return (
			<Section divider>
				<TouchableOpacity
					// #1369 編集はモーダルではなくルート（/[locale]/profile/edit）になった。
					// 「押した先」を E2E から検証できるよう、ログインボタンと同じく testID を持たせる
					testID="profile-edit-button"
					style={styles.row}
					onPress={onEditProfile}
					accessibilityRole="link"
					accessibilityLabel={[profile.display_name, i18n.t("Profile.buttons.editProfile")].filter(Boolean).join(" ")}>
					{avatarUrl ? (
						<Image
							key={avatarUrl}
							source={{ uri: avatarUrl, cacheKey: getCacheKeyForImage(avatarUrl) }}
							style={styles.rowAvatar}
							contentFit="cover"
							transition={0}
							cachePolicy={"disk"}
							// #1785 装飾（隣に表示名が出ている）。理由は下の guest-icon 側のコメント
							accessibilityLabel=""
						/>
					) : (
						// avatarUrl がない場合のフォールバック
						<View style={[styles.rowAvatar, styles.avatarPlaceholder]}>
							<Ionicons name="person-circle-outline" size={40} color={colors.iconPlaceholder} />
						</View>
					)}
					<View style={styles.rowText}>
						<Text style={styles.rowName} numberOfLines={1}>
							{profile.display_name}
						</Text>
						{profile.bio ? (
							<Text style={styles.rowBio} numberOfLines={2}>
								{profile.bio}
							</Text>
						) : null}
					</View>
					<Text style={styles.rowEdit}>{i18n.t("Profile.buttons.edit")}</Text>
					<ChevronRight size={20} color={colors.textTertiary} />
				</TouchableOpacity>
			</Section>
		);
	}

	return (
		<View pointerEvents="box-none" style={{ zIndex: 1 }}>
			{/* Header Navigation */}
			<View style={styles.header} pointerEvents="box-none">
				{/* #948 【仕様】ゲストは locale 非依存のダミー値(profileData.ts)ではなく現在言語の「ゲスト」表示にする */}
				<Text style={[styles.displayName, { color: colors.textPrimary }]} pointerEvents="none">
					{i18n.t("Profile.guestDisplayName")}
				</Text>
			</View>

			{/* 画像・案内・操作 */}
			<Section divider style={styles.info} pointerEvents="box-none">
				<View style={[styles.profileHeader]} pointerEvents="none">
					{/* ゲストはアプリアイコンを表示 */}
					<Image
						key={"guest-icon"}
						source={require("@/assets/images/icon.webp")}
						style={styles.avatar}
						contentFit="cover"
						transition={0}
						cachePolicy={"disk"}
						/*
							#1785 **空の `accessibilityLabel` を «付け忘れ» と読まないこと。**
							expo-image は web で `alt={accessibilityLabel}` を出すので、未指定だと
							`alt` の無い `<img>` になり、axe の `image-alt`(critical) で落ちる
							（実測: マイページの監査。tests/profile/theme.spec.ts）。

							この画像は装飾である。**すぐ隣に表示名（ゲストなら «ゲスト»）が文字で出ている**ので、
							読み上げに名前を 2 度言わせる意味は無い。WCAG の «装飾画像は空の代替テキスト» に従う。
							*/
						accessibilityLabel=""
					/>
				</View>

				<Text style={[styles.bio]} pointerEvents="none">
					{i18n.t("Profile.guestBio")}
				</Text>

				<View style={styles.actionButtons}>
					<PrimaryButton
						testID="profile-login-button"
						style={{ flex: 1 }}
						onPress={onLogin || (() => {})}
						label={i18n.t("auth.btn_login")}
					/>
				</View>
			</Section>
		</View>
	);
}

// #1469 【設計】テーマ依存のスタイルはファクトリで組む（contexts/ThemeProvider.tsx の useThemedStyles）
const createStyles = (c: Palette) =>
	StyleSheet.create({
		row: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
		},
		rowAvatar: {
			width: 56,
			height: 56,
			borderRadius: 28,
		},
		rowText: {
			flex: 1,
			gap: 2,
		},
		rowName: {
			fontSize: 18,
			lineHeight: 24,
			fontWeight: "700",
			color: c.textPrimary,
		},
		rowBio: {
			fontSize: 13,
			lineHeight: 18,
			color: c.textSecondary,
		},
		rowEdit: {
			fontSize: 14,
			color: c.textSecondary,
			marginEnd: -8,
		},
		header: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			paddingHorizontal: 16,
			paddingVertical: 12,
		},
		info: {
			alignItems: "center",
		},
		profileHeader: {
			flexDirection: "row",
			alignItems: "center",
			marginBottom: 16,
		},
		avatar: {
			width: 80,
			height: 80,
			borderRadius: 20,
		},
		avatarPlaceholder: {
			backgroundColor: c.surfaceSubtle,
			justifyContent: "center",
			alignItems: "center",
		},
		displayName: {
			flexShrink: 1,
			fontSize: 18,
			fontWeight: "700",
			color: c.textPrimary,
			textAlign: "left",
			marginBottom: 8,
			letterSpacing: -0.3,
		},
		bio: {
			fontSize: 15,
			color: c.textSecondary,
			textAlign: "center",
			lineHeight: 20,
			marginBottom: 16,
			fontWeight: "400",
		},
		actionButtons: {
			width: "100%",
			flexDirection: "row",
			gap: 8,
		},
	});
