import { Camera, MapPin, RotateCcw, type LucideIcon } from "lucide-react-native";
import React from "react";
import { StyleSheet, View } from "react-native";
import { useAppTheme } from "@/contexts/ThemeProvider";
import { Txt } from "@/features/rewards/components/parts";
import i18n from "@/lib/i18n";

const HOW: readonly { icon: LucideIcon; key: "howReward" | "howCount" | "howRefund" }[] = [
	{ icon: Camera, key: "howReward" },
	{ icon: MapPin, key: "howCount" },
	{ icon: RotateCcw, key: "howRefund" },
];

/** 応援と報酬の仕組み。店舗詳細のシートと、まだ応援の無い「店舗を応援する」で同じものを使う */
export function SupportHow({ periodDays }: { periodDays: number }) {
	const { colors } = useAppTheme();
	return (
		<View style={styles.how} testID="support-how">
			{HOW.map(({ icon: Icon, key }) => (
				<View key={key} style={styles.howRow}>
					<Icon size={20} color={colors.textSecondary} style={styles.howIcon} />
					<Txt style={styles.howText}>{i18n.t(`Support.${key}`, { days: periodDays })}</Txt>
				</View>
			))}
		</View>
	);
}

const styles = StyleSheet.create({
	how: { gap: 14 },
	howRow: { flexDirection: "row", gap: 12 },
	howIcon: { marginTop: 1 },
	howText: { flex: 1, lineHeight: 21 },
});
