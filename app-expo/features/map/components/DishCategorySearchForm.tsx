import React, { useState, useCallback, useEffect, useRef } from "react";
import { View, StyleSheet } from "react-native";
import i18n from "@/lib/i18n";
import type { QueryDishCategoryVariantsResponse } from "@shared/api/v1/res";
import { Section } from "@/components/Section";
import { DishCategoryAutocomplete } from "@/components/DishCategoryAutocomplete";

interface DishCategorySearchFormProps {
	/** Called when user selects a suggestion */
	onSuggestionSelect: (suggestion: QueryDishCategoryVariantsResponse[number]) => void;
	/** Called when user clears the input */
	onClear?: () => void;
	/** Called when the component is mounted */
	onMount?: () => void;
	/** Called when the component is unmounted */
	onUnmount?: (dishCategoryName: string) => void;
	/** Placeholder text for the autocomplete input */
	placeholder?: string;
	/**
	 * 見出し。`null` を渡すと描かない。
	 *
	 * #1386 ルート（`app/[locale]/restaurant/[restaurantId]/dish-category.tsx`）に
	 * 載せるときは `ScreenHeader` がタイトルを持つため `null` を渡す。
	 * `features/profile/components/LocationSearchForm.tsx` と同じ形。
	 */
	title?: string | null;
	/** Test ID for the autocomplete input */
	testID?: string;
}

/**
 * Dish Category Search Form Component
 *
 * 上端の余白は、地点の検索（features/profile/components/LocationSearchForm.tsx）と同じ `Section` が持つ。
 * 安全領域は、載せる画面の `ScreenHeader` が確保する。
 */
export function DishCategorySearchForm({
	onSuggestionSelect,
	onClear,
	onMount,
	onUnmount,
	placeholder = i18n.t("Map.placeholders.enterDishCategory"),
	title = i18n.t("Map.actions.selectDishCategory"),
	testID,
}: DishCategorySearchFormProps) {
	// Internal state - isolated from parent re-renders
	const [dishCategoryName, setDishCategoryName] = useState("");
	/* 最新の値をアンマウント時に渡すために使用 */
	const latestRef = useRef(dishCategoryName);

	/* 最新の dishCategoryName を保持 */
	useEffect(() => {
		latestRef.current = dishCategoryName;
	}, [dishCategoryName]);

	/* ライフサイクル管理 */
	useEffect(() => {
		onMount?.();
		return () => {
			onUnmount?.(latestRef.current);
		};
	}, [onMount, onUnmount]);

	/* 提案選択ハンドラ */
	const handleSuggestionSelect = useCallback(
		(suggestion: { dishCategoryId: string; label: string }) => {
			onSuggestionSelect(suggestion);
			// 提案選択後に onUnmount 時に空文字を渡すためにリセット
			latestRef.current = "";
		},
		[onSuggestionSelect],
	);

	/* クリアハンドラ */
	const handleClear = useCallback(() => {
		onClear?.();
		setDishCategoryName("");
	}, [onClear]);

	return (
		<Section title={title ?? undefined}>
			<View style={styles.autocompleteContainer}>
				<DishCategoryAutocomplete
					value={dishCategoryName}
					onChangeText={setDishCategoryName}
					onSelectSuggestion={handleSuggestionSelect}
					onClear={handleClear}
					placeholder={placeholder}
					autofocus={true}
					testID={testID}
				/>
			</View>
		</Section>
	);
}

const styles = StyleSheet.create({
	autocompleteContainer: {
		// 候補の一覧が出ても下の内容が動かないよう、先に高さを取っておく
		minHeight: 300,
	},
});
