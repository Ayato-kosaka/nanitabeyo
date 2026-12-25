import { phoneText } from "@shared/domain/phone";
import { Phone } from "lucide-react-native";
import React from "react";
import { Linking } from "react-native";
import { ActionRow } from "@/components/ActionRow";
import { buildTelUrl } from "@/features/restaurant/lib/telUrl";
import { useLogger } from "@/hooks/useLogger";
import i18n from "@/lib/i18n";

/** 画面で手続きできない場合の連絡先。番号はログに残さない */
export function CallStore({ phone, isLast = true }: { phone: string; isLast?: boolean }) {
	const { logFrontendEvent } = useLogger();
	const call = () => {
		logFrontendEvent({ event_name: "booking_call_pressed", error_level: "log", payload: {} });
		void Linking.openURL(buildTelUrl(phone)).catch(() => {
			// 電話のできない端末（iPad など）。番号は行に表示している
		});
	};
	return (
		<ActionRow
			icon={Phone}
			text={i18n.t("Booking.call")}
			note={phoneText(phone)}
			label={`${i18n.t("Booking.call")} ${phoneText(phone)}`}
			isLast={isLast}
			onPress={call}
			testID="booking-call"
		/>
	);
}
