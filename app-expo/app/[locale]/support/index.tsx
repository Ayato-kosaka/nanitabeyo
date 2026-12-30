import type { MySupports } from "@shared/contracts/supports";
import { useIsFocused } from "@react-navigation/native";
import { router, useFocusEffect } from "expo-router";
import React, { useCallback, useRef } from "react";
import { View, StyleSheet } from "react-native";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { usePickedRestaurantStore } from "@/features/restaurantPicker/stores/usePickedRestaurantStore";
import { SupportFrame, SupportLoaded } from "@/features/support/components/SupportFrame";
import { SupportsView } from "@/features/support/components/SupportsView";
import { BottomArea } from "@/features/support/components/parts";
import { useSupportSheet } from "@/features/support/hooks/useSupportSheet";
import { useSupportsApi } from "@/features/support/hooks/useSupportsApi";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** #2280 店舗を応援する。自分の応援の一覧と、次に応援する店舗を選ぶ操作 */
export default function SupportsScreen() {
	const { locale } = useLocale();
	return (
		<SupportFrame
			title={i18n.t("Support.title")}
			parent={{ pathname: "/[locale]/(tabs)/profile", params: { locale } }}
			testID="supports-screen">
			{(userId) => <Supports userId={userId} />}
		</SupportFrame>
	);
}

function Supports({ userId }: { userId: string }) {
	const { locale } = useLocale();
	const api = useSupportsApi();
	// 支払いや結果の画面から戻るたびに取り直す。取り直している間は、前の内容を表示したままにする
	const loaded = useLoad<MySupports>(useIsFocused() ? `supports:${userId}` : null, api.mine);
	const { support, sheet } = useSupportSheet();

	// 「地図から店を選ぶ」の結果を、戻ってきたときに 1 回だけ受け取る
	const isPicking = useRef(false);
	useFocusEffect(
		useCallback(() => {
			if (!isPicking.current) return;
			isPicking.current = false;
			const picked = usePickedRestaurantStore.getState().consume();
			if (picked) support?.(picked.restaurantId);
		}, [support]),
	);

	return (
		<SupportLoaded loaded={loaded} testID="supports">
			{(mine) => (
				<View style={styles.screen}>
					<View style={styles.screen}>
						<SupportsView
							mine={mine}
							onOpen={(supportId) =>
								router.push({ pathname: "/[locale]/support/result/[supportId]", params: { locale, supportId } })
							}
						/>
					</View>
					{support ? (
						<BottomArea>
							<SubmitButton
								label={i18n.t("Support.pickStore")}
								onPress={() => {
									isPicking.current = true;
									router.push({ pathname: "/[locale]/pick-restaurant", params: { locale, mode: "pick" } });
								}}
								testID="supports-pick-button"
							/>
						</BottomArea>
					) : null}
					{sheet}
				</View>
			)}
		</SupportLoaded>
	);
}

const styles = StyleSheet.create({ screen: { flex: 1 } });
