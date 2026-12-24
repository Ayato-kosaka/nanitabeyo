/**
 * #2194 お知らせの一斉送信の末尾。店が消せないように、本文とは別に付ける。
 *
 * 【設計】広告のメールには、送る人の名前・住所・問い合わせ先と、配信を止める方法を書く義務がある。
 * 本文に書いてもらうと忘れられるので、画面の見本と実際に送る文の両方がここで作る。
 */
export type BroadcastSender = { name: string; address: string | null; contact: string | null };

/** 送る前に足りないもの。住所か問い合わせ先が無い店からは送れない */
export const missingForBroadcast = (sender: BroadcastSender): ("address" | "contact")[] => [
	...(sender.address ? [] : (["address"] as const)),
	...(sender.contact ? [] : (["contact"] as const)),
];

export const broadcastFooter = ({ name, address, contact }: BroadcastSender, stopUrl: string): string =>
	[
		"――――――――――",
		`このメールは、${name}からのお知らせの受信に同意されたお客様へ送信しています。`,
		`配信の停止: ${stopUrl}`,
		"",
		name,
		...(address ? [address] : []),
		...(contact ? [`お問い合わせ: ${contact}`] : []),
	].join("\n");
