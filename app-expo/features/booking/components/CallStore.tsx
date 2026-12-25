import { phoneText } from "@shared/domain/phone";
import { Phone } from "lucide-react-native";
import React from "react";
import { Linking } from "react-native";
import { SecondaryButton } from "@/features/booking/components/parts";
import { buildTelUrl } from "@/features/restaurant/lib/telUrl";
import { useLogger } from "@/hooks/useLogger";
import i18n from "@/lib/i18n";

/** ネットで決められないときの出口。番号はログに残さない */
export function CallStore({ phone }: { phone: string }) {
	const { logFrontendEvent } = useLogger();
	const call = () => {
		logFrontendEvent({ event_name: "booking_call_pressed", error_level: "log", payload: {} });
		void Linking.openURL(buildTelUrl(phone)).catch(() => {
			// 電話のできない端末（iPad など）。番号はボタンに出ている
		});
	};
	return (
		<SecondaryButton
			label={`${i18n.t("Booking.call")} ${phoneText(phone)}`}
			icon={Phone}
			onPress={call}
			testID="booking-call"
		/>
	);
}
