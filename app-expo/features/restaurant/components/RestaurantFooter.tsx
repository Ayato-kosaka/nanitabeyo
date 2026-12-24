import React from "react";
import { StyleSheet, View } from "react-native";
import { CalendarCheck, Navigation, Phone } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PrimaryButton } from "@/components/PrimaryButton";
import { RestaurantActionButton } from "@/features/restaurant/components/RestaurantActionButton";
import type { RestaurantReservationSlot } from "@/features/restaurant/slots";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import i18n from "@/lib/i18n";

type Props = {
	reservation: RestaurantReservationSlot | null;
	hasPhone: boolean;
	/** 電話の有無が決まったか。決まるまで «経路を見る» を出さない（途中で «電話する» に変わる） */
	isSettled: boolean;
	onCall: () => void;
	onOpenDirections: () => void;
};

/**
 * #2194 店のページの下に固定する主ボタン。**このページの赤はここの 1 つだけ。**
 *
 * 予約を受けている店は «予約»（電話は灰で添える）、無ければ «電話する»、
 * 電話も分からない店は «経路を見る»。
 */
export function RestaurantFooter({ reservation, hasPhone, isSettled, onCall, onOpenDirections }: Props) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const insets = useSafeAreaInsets();
	const iconProps = { size: 20, color: FixedColors.onFilled };

	const primary = reservation
		? {
				label: reservation.label,
				icon: <CalendarCheck {...iconProps} />,
				onPress: reservation.onPress,
				testID: "restaurant-detail-reserve-button",
			}
		: hasPhone
			? {
					label: i18n.t("Restaurant.detail.contact.call"),
					icon: <Phone {...iconProps} />,
					onPress: onCall,
					testID: "restaurant-detail-call-button",
				}
			: {
					label: i18n.t("Restaurant.detail.access.directions"),
					icon: <Navigation {...iconProps} />,
					onPress: onOpenDirections,
					testID: "restaurant-detail-directions-primary-button",
				};
	const isPending = !reservation && !isSettled;

	return (
		<View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 12) }]} testID="restaurant-detail-footer">
			{reservation && hasPhone ? (
				<RestaurantActionButton
					label={i18n.t("Restaurant.detail.contact.call")}
					icon={Phone}
					onPress={onCall}
					testID="restaurant-detail-call-button"
				/>
			) : null}
			{isPending ? (
				<View style={[styles.primary, styles.placeholder, { backgroundColor: colors.surfaceSubtle }]} />
			) : (
				<PrimaryButton
					label={primary.label}
					icon={primary.icon}
					onPress={primary.onPress}
					testID={primary.testID}
					borderRadius={12}
					style={styles.primary}
					contentStyle={styles.primaryContent}
				/>
			)}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		bar: {
			flexDirection: "row",
			alignItems: "center",
			gap: 8,
			paddingHorizontal: 16,
			paddingTop: 12,
			borderTopWidth: 1,
			borderTopColor: c.divider,
			backgroundColor: c.surface,
		},
		primary: { flex: 1 },
		primaryContent: { minHeight: 48 },
		placeholder: { height: 48, borderRadius: 12 },
	});
