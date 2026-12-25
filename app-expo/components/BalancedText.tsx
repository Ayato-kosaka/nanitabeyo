import { useState } from "react";
import { Platform, StyleSheet, Text, type TextProps, type TextStyle, type ViewStyle } from "react-native";
import { breakAtWord } from "@/lib/balancedText";

// 空白の無い文字でも、最後の 1 文字だけが次の行に残らないようにする。改行の指定は OS ごとに異なる
const BALANCE: TextProps = Platform.select<TextProps>({
	ios: { lineBreakStrategyIOS: "push-out" },
	android: { textBreakStrategy: "balanced" },
	default: {},
});
/** ブラウザーの改行の規則。「キ／ャンセル」のように語の途中で分けず、文節で改行する。内側の文字にも引き継がれる */
export const WEB_PHRASE = (Platform.OS === "web" ? { lineBreak: "strict", wordBreak: "auto-phrase" } : null) as
	| (TextStyle & ViewStyle)
	| null;
const wrapOnWeb = (textWrap: "balance" | "pretty") =>
	(Platform.OS === "web" ? { ...WEB_PHRASE, textWrap } : null) as TextStyle | null;
const WEB_BALANCE = wrapOnWeb("balance");
const WEB_PROSE = wrapOnWeb("pretty");

/** 右から左の言語では、改行の直後の数字が行の反対側に置かれる（「5 本盛り」が「本盛り 5」になる）ため、左から右の文字として始める */
const LINE_START = "\n\u200e";

/** 口コミ・料理の説明などの本文。最後の行に 1〜2 文字だけが残らないように改行する */
export function ProseText({ style, ...props }: TextProps) {
	return <Text {...BALANCE} {...props} style={[style, WEB_PROSE]} />;
}

/** 店舗名・料理名・中央寄せの短い文。1 行に収まらないときは、行の長さが近くなるように、句読点・空白・括弧・中黒・文節の位置で改行する */
export function BalancedText({
	children,
	style,
	...props
}: Omit<TextProps, "children"> & { children: string | null | undefined }) {
	const name = children ?? "";
	const [width, setWidth] = useState(0);
	const { fontSize = 14, letterSpacing = 0 } = StyleSheet.flatten(style) ?? {};
	const text = width > 0 ? breakAtWord(name, width / fontSize, letterSpacing / fontSize, props.numberOfLines) : name;
	return (
		<Text
			{...BALANCE}
			{...props}
			// 改行を入れても、読み上げは 1 つの名称のまま
			accessibilityLabel={text === name ? undefined : name}
			style={[style, WEB_BALANCE]}
			onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
			{text.replace(/\n(?=\d)/g, LINE_START)}
		</Text>
	);
}
