import { phoneText } from "@shared/domain/phone";
import { Phone } from "lucide-react-native";
import React, { useMemo } from "react";
import { Linking } from "react-native";
import { ActionRow } from "@/components/ActionRow";
import { buildTelUrl } from "@/features/restaurant/lib/telUrl";
import { useLogger } from "@/hooks/useLogger";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

/**
 * 電話番号の表示。アラビア語の文字に続けて書くと、「-」で区切った番号が逆の順に並ぶ
 * （03-0000-1234 が 1234-0000-03 になる）ため、左から右の順に固定する文字（LRM）を前に置く。
 */
const callText = (phone: string) => `${isRtlLocale(i18n.locale) ? "\u200e" : ""}${phoneText(phone)}`;

/** 店舗への電話。番号はログに残さない */
export function useCallStore() {
	const { logFrontendEvent } = useLogger();
	return useMemo(
		() => ({
			textOf: callText,
			open: (phone: string) => {
				logFrontendEvent({ event_name: "booking_call_pressed", error_level: "log", payload: {} });
				void Linking.openURL(buildTelUrl(phone)).catch(() => {
					// 電話のできない端末（iPad など）。番号は画面に表示している
				});
			},
		}),
		[logFrontendEvent],
	);
}

/** 画面で手続きできない場合の連絡先 */
export function CallStore({ phone }: { phone: string }) {
	const { open, textOf } = useCallStore();
	return (
		<ActionRow
			icon={Phone}
			text={i18n.t("Booking.call")}
			note={textOf(phone)}
			label={`${i18n.t("Booking.call")} ${textOf(phone)}`}
			isLast
			onPress={() => open(phone)}
			testID="booking-call"
		/>
	);
}
