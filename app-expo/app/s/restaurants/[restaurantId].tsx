import React from "react";
import { Redirect, useLocalSearchParams } from "expo-router";

import { resolvePublicLocale } from "@/constants/seoLocales";
import { useLocale } from "@/hooks/useLocale";
import { isRestaurantIdShape } from "@shared/api/v1/constants/shareLinks";

/**
 * #2194 店の共有リンク `/s/restaurants/:restaurantId` の着地点。
 *
 * Universal Links / App Links は全部のパスをアプリへ渡すので、アプリを入れている端末では
 * ここへ来る（入れていない端末では API が同じ URL の HTML を返す）。
 * ID はそのまま店詳細で使えるため、`/s/:token` と違って問い合わせは要らない。
 */
export default function RestaurantShareLinkScreen() {
	const { restaurantId } = useLocalSearchParams<{ restaurantId?: string }>();
	const { locale: deviceLocale } = useLocale();
	const locale = resolvePublicLocale(deviceLocale);

	// 壊れた URL で空の画面に止めない
	if (typeof restaurantId !== "string" || !isRestaurantIdShape(restaurantId)) return <Redirect href={`/${locale}`} />;

	return <Redirect href={{ pathname: "/[locale]/restaurant/[restaurantId]", params: { locale, restaurantId } }} />;
}
