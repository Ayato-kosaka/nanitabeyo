import type { DishMediaEntry } from "@shared/api/v1/res";
import React, { useState } from "react";
import {
	type NativeScrollEvent,
	type NativeSyntheticEvent,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { Image } from "expo-image";
import { Play } from "lucide-react-native";
import { labelWithPr, PrBadge } from "@/components/PrBadge";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import { useContentWidth } from "@/hooks/useContentWidth";
import i18n from "@/lib/i18n";

/** 上部に出す枚数。多いと «めくり切れない» うえに、開いた瞬間の通信が増える */
export const RESTAURANT_HERO_LIMIT = 8;

export type RestaurantHeroMedia = {
	id: string;
	/** 表示する静止画（動画は表紙） */
	imageUrl: string;
	isVideo: boolean;
	/** お店から報酬や無料の提供を受けた投稿（PR の表示） */
	sponsorship?: DishMediaEntry["dish_media"]["sponsorship"];
	/** 押したとき。渡さなければ押せない絵として描く */
	onPress?: () => void;
};

type Props = {
	restaurantName: string;
	media: readonly RestaurantHeroMedia[];
	/** 写真があるかまだ分からない。先に場所を取り、文字が後から押し下げられるのを防ぐ */
	isLoading: boolean;
};

/**
 * #2194 店のページの上部に出す大きな写真・動画。1 枚も無い店では何も描かない。
 *
 * 【設計】動画はここで再生しない。再生すると端末で流れている音楽を止めてしまううえ
 * （`components/VideoPlayer.tsx` は音つきで、ほかの音と混ぜない）、店を開いただけで
 * 動画の通信が始まる。表紙と再生のアイコンを出し、押したら投稿の画面で再生する。
 */
export function RestaurantHero({ restaurantName, media, isLoading }: Props) {
	const styles = useThemedStyles(createStyles);
	const width = useContentWidth();
	const [page, setPage] = useState(0);
	const height = Math.round((width * 3) / 4);

	if (media.length === 0) {
		return isLoading ? (
			<View testID="restaurant-detail-hero-loading">
				<SkeletonShimmer width={width} height={height} borderRadius={0} />
			</View>
		) : null;
	}

	const total = media.length;
	const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
		const next = Math.round(event.nativeEvent.contentOffset.x / width);
		setPage(Math.min(Math.max(next, 0), total - 1));
	};

	return (
		// めくる向きは言語によらず左から右に揃える（右から左にすると web と端末で位置の数え方が食い違う）
		<View {...withWritingDirection("ltr", [styles.container, { width, height }])} testID="restaurant-detail-hero">
			<ScrollView
				horizontal
				pagingEnabled
				scrollEnabled={total > 1}
				showsHorizontalScrollIndicator={false}
				onScroll={handleScroll}
				scrollEventThrottle={32}>
				{media.map((item, index) => (
					<Pressable
						key={item.id}
						style={{ width, height }}
						onPress={item.onPress}
						disabled={!item.onPress}
						accessibilityRole={item.onPress ? "button" : "image"}
						accessibilityLabel={labelWithPr(
							item.sponsorship,
							i18n.t(item.isVideo ? "Restaurant.detail.hero.video" : "Restaurant.detail.hero.photo", {
								name: restaurantName,
								index: index + 1,
								total,
							}),
						)}
						testID="restaurant-detail-hero-item">
						<Image
							source={{ uri: item.imageUrl }}
							style={StyleSheet.absoluteFill}
							contentFit="cover"
							cachePolicy="memory-disk"
							transition={100}
							recyclingKey={item.id}
							// 親の Pressable が読み上げるので、画像は飾りとして扱う
							alt=""
							accessibilityElementsHidden
							importantForAccessibility="no"
						/>
						<PrBadge sponsorship={item.sponsorship} style={styles.prBadge} />
						{item.isVideo ? (
							<View style={styles.playBadge} pointerEvents="none">
								<Play size={24} color={FixedColors.onMedia} fill={FixedColors.onMedia} />
							</View>
						) : null}
					</Pressable>
				))}
			</ScrollView>
			{total > 1 ? (
				<View style={styles.counter} pointerEvents="none" testID="restaurant-detail-hero-counter">
					<Text style={styles.counterText}>{`${page + 1} / ${total}`}</Text>
				</View>
			) : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		container: { backgroundColor: c.surfaceSubtle },
		prBadge: { position: "absolute", left: 12, bottom: 12 },
		playBadge: {
			position: "absolute",
			top: "50%",
			left: "50%",
			width: 56,
			height: 56,
			marginTop: -28,
			marginLeft: -28,
			borderRadius: 28,
			alignItems: "center",
			justifyContent: "center",
			backgroundColor: "rgba(0,0,0,0.5)",
		},
		counter: {
			position: "absolute",
			right: 12,
			bottom: 12,
			paddingHorizontal: 10,
			paddingVertical: 4,
			borderRadius: 12,
			backgroundColor: "rgba(0,0,0,0.6)",
		},
		counterText: { fontSize: 12, fontWeight: "700", color: FixedColors.onMedia },
	});
