import React, { type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardAwareForm } from "@/components/KeyboardAwareForm";
import { ScreenHeader } from "@/components/ScreenHeader";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { CONTACT_FIELDS, type Focus } from "@/features/booking/components/ContactForm";
import { withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

/**
 * 予約の画面の骨組み。上に題、下に主ボタン。
 *
 * 【設計】主ボタンは流れの最後ではなく画面の下に固定する。連絡先の画面は長く、送るボタンを探させない。
 * 広い画面（iPad・ブラウザ）では、文と入力欄が横に伸びすぎないように幅を止める。
 */
export function BookingFrame({
	title,
	onBack,
	bar,
	footer,
	children,
	scrollKey,
	testID,
}: {
	title: string;
	onBack: () => void;
	/** 題のすぐ下に出し続けるもの（押さえの残り） */
	bar?: ReactNode;
	footer?: ReactNode;
	children: (focus: Focus) => ReactNode;
	/** 変わると、いちばん上から読み直せる位置に戻る */
	scrollKey?: string;
	testID: string;
}) {
	const styles = useThemedStyles(createStyles);
	const insets = useSafeAreaInsets();
	return (
		<View style={styles.screen}>
			<ScreenHeader title={title} onPressBack={onBack} testID={testID} />
			<BookingDirection>
				{bar}
				<KeyboardAwareForm
					key={scrollKey}
					fields={CONTACT_FIELDS}
					bottomNode={
						footer ? (
							<View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
								<View style={styles.inner}>{footer}</View>
							</View>
						) : undefined
					}>
					{(focus) => <View style={styles.body}>{children(focus)}</View>}
				</KeyboardAwareForm>
			</BookingDirection>
		</View>
	);
}

/** アプリ全体はまだ右から左の並びに対応していない（`lib/rtlLocales.ts`）。予約の画面の中だけ、言語の向きに合わせる */
export function BookingDirection({ children }: { children: ReactNode }) {
	return <View {...withWritingDirection(isRtlLocale(i18n.locale) ? "rtl" : "ltr", { flex: 1 })}>{children}</View>;
}

const WIDTH = 640;
const createStyles = (c: Palette) =>
	StyleSheet.create({
		screen: { flex: 1, backgroundColor: c.surface },
		body: { width: "100%", maxWidth: WIDTH, alignSelf: "center", padding: 16, gap: 24 },
		footer: {
			paddingTop: 12,
			paddingHorizontal: 16,
			borderTopWidth: 1,
			borderTopColor: c.divider,
			backgroundColor: c.surface,
			// ブラウザの下の帯に隠れない
			...Platform.select({ web: { paddingBottom: 12 }, default: {} }),
		},
		inner: { width: "100%", maxWidth: WIDTH - 32, alignSelf: "center", gap: 8 },
	});
