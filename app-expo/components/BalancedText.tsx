import { useState } from "react";
import { Platform, StyleSheet, Text, type TextProps, type TextStyle } from "react-native";
import { breakAtSpace } from "@/lib/balancedText";

// 空白の無い文字でも、最後の 1 文字だけが次の行に残らないようにする。改行の指定は OS ごとに異なる
const BALANCE: TextProps = Platform.select<TextProps>({
	ios: { lineBreakStrategyIOS: "push-out" },
	android: { textBreakStrategy: "balanced" },
	default: {},
});
const WEB_BALANCE = (Platform.OS === "web" ? { textWrap: "balance" } : null) as TextStyle | null;

/** 店舗名・料理名・中央寄せの短い文。1 行に収まらないときは、2 行の長さが近くなるように、空白があればその位置で改行する */
export function BalancedText({
	children,
	style,
	...props
}: Omit<TextProps, "children"> & { children: string | null | undefined }) {
	const name = children ?? "";
	const [width, setWidth] = useState(0);
	const { fontSize = 14, letterSpacing = 0 } = StyleSheet.flatten(style) ?? {};
	const text = width > 0 ? breakAtSpace(name, width / fontSize, letterSpacing / fontSize) : name;
	return (
		<Text
			{...BALANCE}
			{...props}
			// 改行を入れても、読み上げは 1 つの名称のまま
			accessibilityLabel={text === name ? undefined : name}
			style={[style, WEB_BALANCE]}
			onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
			{text}
		</Text>
	);
}
