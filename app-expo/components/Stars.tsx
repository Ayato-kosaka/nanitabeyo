import React from "react";
import { type StyleProp, StyleSheet, type TextStyle, View } from "react-native";
import { FontAwesome } from "@expo/vector-icons";
import { FixedColors } from "@/constants/Palette";
import { useAppTheme } from "@/contexts/ThemeProvider";
import i18n from "@/lib/i18n";

interface StarsProps {
	rating: number; // 評価 (例: 4.5)
	maxStars?: number; // 最大星数 (デフォルト: 5)
	size?: number; // 星のサイズ (デフォルト: 12)
	color?: string; // 星の色 (デフォルト: gold)
	/** 写真・動画の上に置くか。未評価の部分を半透明の白にし、文字と同じ影を付ける */
	onMedia?: boolean;
}

/**
 * 評価の星。
 *
 * #2235 【設計】塗りつぶしの星を 2 層で描き、上の層を「評価 ÷ 最大数」の幅で切り抜く。
 * 半分の星と輪郭だけの星は、塗りつぶしの星と外形・大きさが異なり、5 つの間隔が不ぞろいに見えるため使わない。
 */
const Stars: React.FC<StarsProps> = ({ rating, maxStars = 5, size = 12, color = "gold", onMedia = false }) => {
	const { colors } = useAppTheme();
	const share = Math.min(1, Math.max(0, rating / maxStars));
	const row = (starColor: string, style?: StyleProp<TextStyle>) =>
		Array.from({ length: maxStars }, (_, index) => (
			<View key={index} style={[styles.star, { width: size }]}>
				<FontAwesome
					name="star"
					size={size}
					color={starColor}
					style={style}
					importantForAccessibility="no"
					aria-hidden
				/>
			</View>
		));

	return (
		// #939 【修正】星アイコンの並びには名前が無く、スクリーンリーダーでは評価値を判別できなかった。
		// コンテナに評価値のラベルを付け、個々の星アイコン(装飾)は読み上げ対象から除外する
		// (#956 で追加していた Common.ratingLabel ベースのラベルは #939 のこの実装に統一)
		<View style={styles.container} accessible accessibilityLabel={i18n.t("Stars.accessibility.rating", { rating })}>
			{row(onMedia ? FixedColors.onMediaFaint : colors.borderMuted, onMedia && styles.shadow)}
			<View style={[styles.filled, { width: `${share * 100}%` }]}>{row(color)}</View>
		</View>
	);
};

const styles = StyleSheet.create({
	container: { flexDirection: "row" },
	filled: { position: "absolute", top: 0, bottom: 0, start: 0, flexDirection: "row", overflow: "hidden" },
	star: { flexShrink: 0, alignItems: "center" },
	shadow: {
		textShadowColor: "rgba(0, 0, 0, 0.6)",
		textShadowOffset: { width: 0, height: 1 },
		textShadowRadius: 3,
	},
});

export default Stars;
