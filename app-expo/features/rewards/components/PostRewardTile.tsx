import type { PostReward } from "@shared/contracts/rewards";
import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import { StyleSheet, Text } from "react-native";
import { DeletedMediaTombstone } from "@/components/DeletedMediaTombstone";
import { ImageCard } from "@/components/ImageCardGrid";
import { mediaTextShadow } from "@/constants/Elevation";
import { FixedColors } from "@/constants/Palette";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { useLocale } from "@/hooks/useLocale";

/** 投稿の報酬の 1 マス。写真は、いいねした投稿の一覧と同じ部品と比率。下に、額と状態を重ねる */
export function PostRewardTile({
	post,
	currency,
	onPress,
}: {
	post: PostReward;
	currency: string;
	onPress: (dishMediaId: string) => void;
}) {
	const format = useRewardFormat();
	const { locale } = useLocale();
	const amount = format.money(post.amountMinor, currency);
	const state = format.state(post);
	return (
		<ImageCard
			item={{
				id: post.dishMediaId,
				imageUrl: post.thumbnailUrl ?? "",
				title: [post.dishName, post.restaurantName, amount, state].join(" "),
			}}
			onPress={() => onPress(post.dishMediaId)}
			testID="reward-post">
			{post.thumbnailUrl ? null : <DeletedMediaTombstone style={StyleSheet.absoluteFill} />}
			<LinearGradient colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.6)"]} style={styles.shade} pointerEvents="none">
				<Text {...localeTextProps(locale, styles.amount)} numberOfLines={1}>
					{amount}
				</Text>
				<Text {...localeTextProps(locale, styles.state)} numberOfLines={2}>
					{state}
				</Text>
			</LinearGradient>
		</ImageCard>
	);
}

// 写真の上に載る文字なので、配色の設定で変えない
const styles = StyleSheet.create({
	shade: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 32, paddingBottom: 8, paddingHorizontal: 8 },
	amount: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: FixedColors.onMedia, ...mediaTextShadow },
	state: { fontSize: 11, lineHeight: 15, fontWeight: "700", color: FixedColors.onMedia, ...mediaTextShadow },
});
