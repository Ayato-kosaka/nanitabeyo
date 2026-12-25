import React, { useRef } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Chip } from "@/features/booking/components/parts";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

/** 画面の左右の余白。横に流す一覧は画面の端まで見せる */
const INSET = 16;

/** 1 つだけ選ぶチップを横 1 列に並べる（人数・時刻の範囲）。開いたときに、選択中のものが見える位置まで送る */
export function ChipRow({
	label,
	options,
	value,
	onChange,
}: {
	/** 読み上げ用の名前 */
	label: string;
	options: readonly { value: number; label: string; testID?: string }[];
	value: number;
	onChange: (value: number) => void;
}) {
	const list = useRef<ScrollView>(null);
	const isPlaced = useRef(false);
	const isRtl = isRtlLocale(i18n.locale);
	const chips = options.map((option) => (
		<Chip
			key={option.value}
			role="radio"
			label={option.label}
			accessibilityLabel={`${label} ${option.label}`}
			isSelected={option.value === value}
			onPress={() => onChange(option.value)}
			testID={option.testID}
			onLayout={
				option.value === value && !isRtl
					? ({ nativeEvent }) => {
							if (isPlaced.current) return;
							isPlaced.current = true;
							// 手前の 1 つを少し残す（まだ前があると分かるように）
							if (nativeEvent.layout.x > 240)
								list.current?.scrollTo({ x: nativeEvent.layout.x - 120, animated: false });
						}
					: undefined
			}
		/>
	));
	// 右から左の言語では、送る位置の基準が端末とブラウザで異なる。横に流さず、折り返してすべて見せる
	if (isRtl) {
		return (
			<View style={styles.wrap} accessibilityRole="radiogroup" accessibilityLabel={label}>
				{chips}
			</View>
		);
	}
	return (
		<ScrollView
			ref={list}
			horizontal
			showsHorizontalScrollIndicator={false}
			style={styles.row}
			contentContainerStyle={styles.content}
			accessibilityRole="radiogroup"
			accessibilityLabel={label}>
			{chips}
		</ScrollView>
	);
}

const GAP = 10;
const styles = StyleSheet.create({
	row: { marginHorizontal: -INSET },
	// 上下の余白は、選択中のチェックが切れないため
	content: { gap: GAP, paddingHorizontal: INSET, paddingVertical: 6 },
	wrap: { flexDirection: "row", flexWrap: "wrap", gap: GAP, paddingVertical: 6 },
});
