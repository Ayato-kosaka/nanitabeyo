import type { GetRestaurantProfileResponse, RestaurantProfileLinkKind } from "@shared/api/v1/res";
import type { PublicNews, PublicPhoto } from "@shared/contracts/menus";
import { Image } from "expo-image";
import { AtSign, Copy, MapPin, MessageSquareWarning, Phone } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ActionRow } from "@/components/ActionRow";
import { BalancedText, ProseText } from "@/components/BalancedText";
import { BottomSheet } from "@/components/BottomSheet";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { ReportRestaurantSheet } from "@/features/restaurant/components/ReportRestaurantSheet";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useContentWidth } from "@/hooks/useContentWidth";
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

type Props = {
	restaurantId: string;
	restaurantName: string;
	address: string | null;
	profile: GetRestaurantProfileResponse | null;
	news: readonly PublicNews[];
	photos: readonly PublicPhoto[];
	onCopyAddress: () => void;
	onCall: () => void;
	onOpenLink: (link: ProfileLink) => void;
	onOpenPhoto: (index: number) => void;
	onClose: () => void;
};

/**
 * #2235 店舗が登録した住所・電話・SNS・お知らせ・外観と内観。
 *
 * 【設計】店舗詳細の主役は料理の投稿なので、店舗そのものの情報はこの案内にまとめ、
 * 必要な利用者だけが開く。登録の無い項目は、見出しも含めて表示しない。
 */
export function StoreInfoSheet({
	restaurantId,
	restaurantName,
	address,
	profile,
	news,
	photos,
	onCopyAddress,
	onCall,
	onOpenLink,
	onOpenPhoto,
	onClose,
}: Props) {
	const styles = useThemedStyles(createStyles);
	const tile = (useContentWidth() - 32 - 2) / 3;
	const phone = profile?.phone ?? null;
	const [isReporting, setIsReporting] = useState(false);
	return (
		<BottomSheet title={i18n.t("Restaurant.detail.info.title")} onClose={onClose} testID="restaurant-detail-info-sheet">
			<View style={styles.rows}>
				{address ? (
					<ActionRow
						icon={MapPin}
						text={address}
						action={Copy}
						label={`${address} ${i18n.t("Restaurant.detail.access.copy")}`}
						onPress={onCopyAddress}
						testID="restaurant-detail-address"
					/>
				) : null}
				{phone ? (
					<ActionRow
						icon={Phone}
						text={phone.display}
						label={i18n.t("Restaurant.detail.contact.callNumber", { number: phone.display })}
						onPress={onCall}
						testID="restaurant-detail-phone"
					/>
				) : null}
				{(profile?.links ?? []).map((link) => (
					<ActionRow
						key={link.kind}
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
				))}
			</View>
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
									style={[styles.photo, { width: tile, height: tile }]}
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
			<View style={styles.report}>
				<ActionRow
					icon={MessageSquareWarning}
					text={i18n.t("Restaurant.report.action")}
					label={i18n.t("Restaurant.report.accessibility.open", { name: restaurantName })}
					isLast
					onPress={() => setIsReporting(true)}
					testID="restaurant-detail-report-button"
				/>
			</View>
			{/* この案内を閉じずに重ねて開く。iOS は、1 つを閉じる途中で次のモーダルを開けない */}
			{isReporting ? (
				<ReportRestaurantSheet
					visible
					restaurantId={restaurantId}
					restaurantName={restaurantName}
					onClose={() => setIsReporting(false)}
				/>
			) : null}
		</BottomSheet>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		rows: { paddingHorizontal: 16 },
		report: { paddingHorizontal: 16, paddingTop: 12 },
		section: { paddingHorizontal: 16, paddingTop: 24, gap: 12 },
		heading: { fontSize: 15, fontWeight: "700", color: c.textPrimaryAlt },
		news: { flexDirection: "row", gap: 12 },
		newsText: { flex: 1, gap: 4 },
		newsTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: c.textPrimaryAlt },
		newsBody: { fontSize: 13, lineHeight: 20, color: c.textSecondaryStrong },
		newsImage: { width: 72, height: 72, borderRadius: 12, backgroundColor: c.surfacePlaceholder },
		photos: { flexDirection: "row", flexWrap: "wrap", gap: 1 },
		photo: { backgroundColor: c.surfacePlaceholder },
	});
