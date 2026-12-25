import { Image, type ImageContentFit, type ImageRef, type ImageSource } from "expo-image";
import { StyleSheet, View } from "react-native";
import { LoadingIndicator } from "@/components/LoadingIndicator";

/**
 * 動画が始まるまでの表示。
 *
 * #2234 【設計】動画の枠は黒く、料理が見えない時間ができるため、サムネイルを重ねる。
 * 動画の枠を透明にする方法は、Android の描画方式では最初のコマまで黒いままになるため使わない。
 */
export function VideoLoading({ poster, contentFit }: { poster?: ImageSource | ImageRef; contentFit: ImageContentFit }) {
	return (
		<View style={styles.overlay} pointerEvents="none" testID="video-loading">
			{poster ? <Image source={poster} style={StyleSheet.absoluteFill} contentFit={contentFit} /> : null}
			<LoadingIndicator size="small" style={styles.indicator} />
		</View>
	);
}

const styles = StyleSheet.create({
	overlay: {
		...StyleSheet.absoluteFillObject,
		justifyContent: "center",
		alignItems: "center",
		zIndex: 1,
	},
	// 料理の写真の色に紛れないように、暗い円の上に置く
	indicator: { width: 48, height: 48, borderRadius: 24, backgroundColor: "rgba(0, 0, 0, 0.6)" },
});
