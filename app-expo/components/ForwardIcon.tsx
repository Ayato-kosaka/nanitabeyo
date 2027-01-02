import { ChevronLeft, ChevronRight } from "lucide-react-native";
import React from "react";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

/** 押すと次の画面や詳細が開くことを示す矢印。右から左の言語では左を向ける */
export function ForwardIcon({ size = 18, color }: { size?: number; color?: string }) {
	const Icon = isRtlLocale(i18n.locale) ? ChevronLeft : ChevronRight;
	return <Icon size={size} color={color} />;
}
