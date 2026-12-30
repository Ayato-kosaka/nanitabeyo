import React from "react";
import { StyleSheet, Text, View, type ViewProps } from "react-native";

import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";

export interface SectionProps extends ViewProps {
	/** 見出し。画面のタイトルと同じ文言は渡さない */
	title?: string;
	/** 幅いっぱいの行（SettingsMenuItem など）を並べる。左右の余白は行が持つ */
	rows?: boolean;
	/** 下に幅いっぱいの罫線を引く。次の区画が続くときだけ付ける */
	divider?: boolean;
}

/**
 * 画面の 1 区画。面は画面の地と同じ `surface` で、影・角丸・外側の余白を持たない。
 * 区切りは余白と 1px の罫線だけで表す（docs/design-guidelines.md §3）。
 */
export function Section({ title, rows = false, divider = false, style, children, ...rest }: SectionProps) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={[styles.section, rows ? styles.rows : styles.padded, divider && styles.divided, style]} {...rest}>
			{title ? <Text style={[styles.title, rows && styles.titleOverRows]}>{title}</Text> : null}
			{children}
		</View>
	);
}

/**
 * 行と行の間の罫線。左右を 16 空け、区画の罫線（幅いっぱい）と区別する。最後の行の下には置かない。
 * 親が左右の余白を持つ並びでは `inset={false}` にする。
 */
export function RowDivider({ inset = true }: { inset?: boolean }) {
	const styles = useThemedStyles(createStyles);
	return <View style={[styles.rowDivider, inset && styles.rowDividerInset]} />;
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		section: {
			backgroundColor: c.surface,
		},
		padded: {
			paddingHorizontal: 16,
			paddingVertical: 16,
		},
		rows: {
			paddingVertical: 8,
		},
		divided: {
			borderBottomWidth: 1,
			borderBottomColor: c.borderMuted,
		},
		title: {
			fontSize: 15,
			fontWeight: "700",
			color: c.textPrimary,
			marginBottom: 8,
		},
		titleOverRows: {
			paddingHorizontal: 16,
			paddingTop: 8,
			marginBottom: 0,
		},
		rowDivider: {
			height: 1,
			backgroundColor: c.borderMuted,
		},
		rowDividerInset: {
			marginHorizontal: 16,
		},
	});
