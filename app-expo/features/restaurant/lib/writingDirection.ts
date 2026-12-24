import { Platform, type StyleProp, type TextProps, type TextStyle, type ViewProps, type ViewStyle } from "react-native";
import { isRtlLocale } from "@/lib/rtlLocales";

type Direction = "ltr" | "rtl";

/**
 * 1 つの View の中だけ、文字と並びの向きを決める。
 *
 * web では `direction` がスタイルとして無視され（react-native-web が警告を出す）、
 * `dir` 属性だけが効く。端末ではその逆。
 */
export function withWritingDirection(direction: Direction, style?: StyleProp<ViewStyle>): ViewProps {
	return Platform.OS === "web" ? ({ dir: direction, style } as ViewProps) : { style: [style, { direction }] };
}

/**
 * 中身が日本語や数字だけの文字（店名・住所・時刻）を、画面の言語の側に寄せる。
 *
 * 何もしないと web は «中身» から向きを決めるので、アラビア語の画面で店名だけが左に離れ、
 * 時刻の並びも «翌日» の語が付いた行とそうでない行で逆になる。
 */
export function localeTextProps(locale: string | undefined, style: StyleProp<TextStyle>): TextProps {
	if (!locale || !isRtlLocale(locale)) return { style };
	return Platform.OS === "web"
		? ({ dir: "rtl", style } as TextProps)
		: { style: [style, { writingDirection: "rtl", textAlign: "right" }] };
}
