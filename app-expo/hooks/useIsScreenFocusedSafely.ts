import { NavigationContext } from "@react-navigation/native";
import { useContext, useEffect, useState } from "react";

/**
 * この画面が前面か（別ルートへ push されていないか）を、**例外を投げずに**判定する。
 *
 * ⚠️ `useIsFocused()` は使えない。このコンポーネントは ActionSheet などの Portal 配下
 * （`Portal.Host` は `<Stack>` を包んでいる = ナビゲータの外）でも描かれるため、
 * ナビゲーションコンテキストが無い経路があり、フックが例外を投げてアプリごと落ちる
 * （Detox run 32658978146 で実測）。
 *
 * `NavigationContext` は**無ければ `undefined` を返すだけ**なので安全に読める。
 * hook の本数も常に固定になる（条件付き hook にならない）。
 *
 * #1641: 以前は `isScreenFocused` prop で呼び出し元から受け取る設計だったが、
 * **呼び出し元（`DishMediaContent`）が一度も渡していなかった**ため常に «フォーカスあり»
 * 扱いになり、別ルートへ push しても WebView が生き残って音が鳴り続けていた。
 * prop 経由だと «渡し忘れが無音で成立してしまう» ので、ここで自分で取る。
 */
export function useIsScreenFocusedSafely(fallback: boolean): boolean {
	const navigation = useContext(NavigationContext);
	const [focused, setFocused] = useState(true);
	useEffect(() => {
		if (!navigation) return;
		setFocused(navigation.isFocused());
		const unsubscribeFocus = navigation.addListener("focus", () => setFocused(true));
		const unsubscribeBlur = navigation.addListener("blur", () => setFocused(false));
		return () => {
			unsubscribeFocus();
			unsubscribeBlur();
		};
	}, [navigation]);
	// ナビゲータの外（Portal 配下）では判定できない。呼び出し元の指定 → «前面» の順で倒す
	return navigation ? focused : fallback;
}
