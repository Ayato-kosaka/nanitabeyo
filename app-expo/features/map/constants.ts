import type { Region } from "react-native-maps";

export const mapReviewsKey = (id: string) => `mapReviews-${id}`;

export const INITIAL_REGION: Region = {
	latitude: 35.6762,
	longitude: 139.6503,
	latitudeDelta: 0.01,
	longitudeDelta: 0.01,
};

export const REGION_JP: Region = {
	// 日本のだいたいの中心
	latitude: 36.2048,
	longitude: 138.2529,
	// 日本全体が入るくらいのデルタ（お好みで調整）
	latitudeDelta: 20,
	longitudeDelta: 20,
};
