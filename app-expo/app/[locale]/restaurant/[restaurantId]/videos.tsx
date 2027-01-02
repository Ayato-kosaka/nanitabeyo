import { Redirect, useLocalSearchParams } from "expo-router";
import React from "react";

/** #2404 お店の動画の一覧は、店舗詳細の「この店の料理」にまとめた。公開済みの URL を開いた場合は、店舗詳細へ移す */
export default function RestaurantVideosRedirect() {
	const { locale, restaurantId } = useLocalSearchParams<{ locale: string; restaurantId: string }>();
	return <Redirect href={{ pathname: "/[locale]/restaurant/[restaurantId]", params: { locale, restaurantId } }} />;
}
