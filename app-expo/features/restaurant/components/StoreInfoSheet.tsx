import type { GetRestaurantProfileResponse, RestaurantProfileLinkKind } from "@shared/api/v1/res";
import type { PublicNews, PublicPhoto } from "@shared/contracts/menus";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { AtSign, Check, Copy, MapPin, Phone, type LucideIcon } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { BalancedText, ProseText } from "@/components/BalancedText";
import { BottomSheet } from "@/components/BottomSheet";
import { ForwardIcon } from "@/components/ForwardIcon";
import { RowDivider } from "@/components/Section";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useContentWidth } from "@/hooks/useContentWidth";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/** サービスの名前は固有名詞なので、どの言語でもこのまま表示する */
const SOCIAL_NAMES: Record<RestaurantProfileLinkKind, string> = {
	instagram: "Instagram",
	x: "X",
	tiktok: "TikTok",
	facebook: "Facebook",
};

type ProfileLink = GetRestaurantProfileResponse["links"][number];

/** どのアカウントを開くか。URL から読み取れない場合は表示しない */
const accountOf = ({ kind, url }: ProfileLink): string | undefined => {
	const name = /^https:\/\/[^/]+\/@?([\w.]+)\/?(?:\?.*)?$/.exec(url)?.[1];
	return name && kind !== "facebook" ? `@${name}` : undefined;
};

export type StoreInfo = {
	address: string | null;
	phone: GetRestaurantProfileResponse["phone"];
	links: GetRestaurantProfileResponse["links"];
	news: readonly PublicNews[];
	/** 外観・内観など */
	photos: readonly PublicPhoto[];
};
export const hasStoreInfo = ({ address, phone, links, news, photos }: StoreInfo): boolean =>
	address !== null || phone !== null || links.length > 0 || news.length > 0 || photos.length > 0;

/**
 * #2404 店舗の住所・電話・SNS・お知らせ・外観と内観。
 *
 * 【設計】店舗詳細の主役は料理の写真なので、店舗そのものの情報はこの案内にまとめ、必要な利用者だけが開く。
 * 登録の無い項目は、見出しも含めて表示しない。
 */
export function StoreInfoSheet({
	restaurantName,
	info: { address, phone, links, news, photos },
	onCopyAddress,
	onCall,
	onOpenLink,
	onOpenPhoto,
	onClose,
}: {
	restaurantName: string;
	info: StoreInfo;
	onCopyAddress: () => void;
	onCall: () => void;
	onOpenLink: (link: ProfileLink) => void;
	onOpenPhoto: (index: number) => void;
	onClose: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const tile = Math.floor((useContentWidth() - 32 - 2) / 3);
	// 画面の下端の通知はこの案内の裏に隠れるため、コピーしたことは行の中で示す
	const [isCopied, setIsCopied] = useState(false);
	const copyAddress = async () => {
		if (!address) return;
		onCopyAddress();
		await Clipboard.setStringAsync(address);
		setIsCopied(true);
	};
	const rows = [
		address ? (
			<InfoRow
				icon={MapPin}
				text={address}
				note={isCopied ? i18n.t("Restaurant.detail.access.copied") : undefined}
				action={isCopied ? Check : Copy}
				label={`${address} ${i18n.t("Restaurant.detail.access.copy")}`}
				onPress={copyAddress}
				testID="restaurant-detail-address"
			/>
		) : null,
		phone ? (
			<InfoRow
				icon={Phone}
				text={phone.display}
				label={i18n.t("Restaurant.detail.contact.callNumber", { number: phone.display })}
				onPress={onCall}
				testID="restaurant-detail-phone"
			/>
		) : null,
		...links.map((link) => (
			<InfoRow
				icon={AtSign}
				text={SOCIAL_NAMES[link.kind]}
				note={accountOf(link)}
				label={i18n.t("Restaurant.detail.contact.openSocial", {
					name: restaurantName,
					service: SOCIAL_NAMES[link.kind],
				})}
				onPress={() => onOpenLink(link)}
				testID={`restaurant-detail-social-${link.kind}`}
			/>
		)),
	].filter((row) => row !== null);
	return (
		<BottomSheet title={i18n.t("Restaurant.detail.info.title")} onClose={onClose} testID="restaurant-detail-info-sheet">
			{rows.map((row, index) => (
				<React.Fragment key={row.props.testID}>
					{index > 0 ? <RowDivider /> : null}
					{row}
				</React.Fragment>
			))}
			{news.length > 0 ? (
				<View style={styles.section} testID="restaurant-detail-news">
					<Text {...localeTextProps(i18n.locale, styles.heading)} accessibilityRole="header">
						{i18n.t("Restaurant.detail.news.title")}
					</Text>
					{news.map((item) => (
						<View key={item.id} style={styles.news}>
							<View style={styles.newsText}>
								<BalancedText {...localeTextProps(i18n.locale, styles.newsTitle)}>{item.title}</BalancedText>
								{item.body ? (
									<ProseText {...localeTextProps(i18n.locale, styles.newsBody)}>{item.body}</ProseText>
								) : null}
							</View>
							{item.image ? (
								<Image source={{ uri: item.image.thumbUrl }} style={styles.newsImage} contentFit="cover" alt="" />
							) : null}
						</View>
					))}
				</View>
			) : null}
			{photos.length > 0 ? (
				<View style={styles.section} testID="restaurant-detail-photos">
					<Text {...localeTextProps(i18n.locale, styles.heading)} accessibilityRole="header">
						{i18n.t("Restaurant.detail.photos.title")}
					</Text>
					<View style={styles.photos}>
						{photos.map((photo, index) => (
							<Pressable
								key={photo.id}
								onPress={() => onOpenPhoto(index)}
								accessibilityRole="button"
								accessibilityLabel={
									photo.caption ?? i18n.t("Restaurant.detail.photos.item", { index: index + 1, total: photos.length })
								}
								testID="restaurant-detail-photo">
								<Image
									source={{ uri: photo.image.thumbUrl }}
									style={[styles.photo, { width: tile, height: (tile * 4) / 3 }]}
									contentFit="cover"
									contentPosition={{ left: `${photo.image.focal.x}%`, top: `${photo.image.focal.y}%` }}
									cachePolicy="memory-disk"
									alt=""
								/>
							</Pressable>
						))}
					</View>
				</View>
			) : null}
		</BottomSheet>
	);
}

function InfoRow({
	icon: Icon,
	text,
	note,
	action: Action = ForwardIcon,
	label,
	onPress,
	testID,
}: {
	icon: LucideIcon;
	text: string;
	note?: string;
	/** 右端のアイコン。既定は「進む」 */
	action?: React.ComponentType<{ size?: number; color?: string }>;
	label: string;
	onPress: () => void;
	testID: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { lightImpact } = useHaptics();
	return (
		<Pressable
			style={({ pressed }) => [styles.row, pressed && styles.pressed]}
			onPress={() => {
				lightImpact();
				onPress();
			}}
			accessibilityRole="button"
			accessibilityLabel={label}
			testID={testID}>
			<Icon size={20} color={colors.textSecondary} />
			<View style={styles.rowText}>
				<Text {...localeTextProps(i18n.locale, styles.text)}>{text}</Text>
				{note ? (
					<Text {...localeTextProps(i18n.locale, styles.note)} accessibilityLiveRegion="polite">
						{note}
					</Text>
				) : null}
			</View>
			<Action size={18} color={colors.textTertiary} />
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		row: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			minHeight: 52,
			paddingHorizontal: 16,
			paddingVertical: 12,
		},
		pressed: { opacity: 0.6 },
		rowText: { flex: 1 },
		text: { fontSize: 15, lineHeight: 22, color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 18, color: c.textSecondary },
		section: { paddingHorizontal: 16, paddingTop: 20, gap: 12 },
		heading: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		news: { flexDirection: "row", gap: 12 },
		newsText: { flex: 1, gap: 4 },
		newsTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: c.textPrimaryAlt },
		newsBody: { fontSize: 13, lineHeight: 20, color: c.textSecondaryStrong },
		newsImage: { width: 72, height: 72, borderRadius: 12, backgroundColor: c.surfacePlaceholder },
		photos: { flexDirection: "row", flexWrap: "wrap", gap: 1 },
		photo: { backgroundColor: c.surfacePlaceholder },
	});
