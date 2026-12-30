/**
 * #856 【責務】
 * 結果画面のコメント一覧を描画する。
 *
 * コメントは参加者単位の1件なので、候補ごとのコメントとは分けて扱う。
 */
import { Fragment } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { DishCategoryGroupVoteDetailResponse } from "@shared/api/v1/res";
import { RowDivider, Section } from "@/components/Section";
import { type Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import i18n from "@/lib/i18n";

type Props = {
	participants: DishCategoryGroupVoteDetailResponse["participants"];
};

export function DishCategoryGroupVoteComments({ participants }: Props) {
	const styles = useThemedStyles(createStyles);
	const commenters = participants.filter((participant) => participant.comment);
	if (commenters.length === 0) return null;

	return (
		<Section title={i18n.t("DishCategoryGroupVotes.commentsTitle")} rows style={styles.container}>
			{commenters.map((participant, index) => (
				<Fragment key={participant.id}>
					{index > 0 ? <RowDivider /> : null}
					<View style={styles.commentRow}>
						<Text style={styles.name}>{participant.displayName}</Text>
						<Text style={styles.comment}>{participant.comment!}</Text>
					</View>
				</Fragment>
			))}
		</Section>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		// 候補の一覧とは別の区画なので、幅いっぱいの罫線で分ける
		container: {
			marginTop: 8,
			borderTopWidth: 1,
			borderTopColor: c.borderMuted,
		},
		commentRow: {
			paddingHorizontal: 16,
			paddingVertical: 12,
		},
		name: {
			fontSize: 13,
			fontWeight: "800",
			color: c.textPrimaryAlt,
		},
		comment: {
			marginTop: 4,
			fontSize: 14,
			lineHeight: 20,
			color: c.textSecondaryStrong,
		},
	});
