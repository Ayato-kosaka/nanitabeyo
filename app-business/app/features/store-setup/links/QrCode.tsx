import { useQuery } from "@tanstack/react-query";
import { cx } from "../../../lib/cx";

/** 作るだけなら通信が要らない。部品は重いので、開いたときに読む */
const qrOf = (url: string, size: number) => ({
	queryKey: ["qr", url, size],
	staleTime: Infinity,
	networkMode: "always" as const,
	queryFn: async () => {
		const { toDataURL } = await import("qrcode");
		// 紙に刷ると汚れや折り目が付くので、欠けても読める段（Q）にする
		return toDataURL(url, { margin: 2, width: size, errorCorrectionLevel: "Q" });
	},
});

export function QrCode({ url, label, className }: { url: string; label: string; className?: string }) {
	const { data } = useQuery(qrOf(url, 1024));
	return data ? (
		<img src={data} alt={label} className={cx("rounded-m border border-line", className)} />
	) : (
		<div aria-hidden className={cx("rounded-m bg-surface-2", className)} />
	);
}

/** 印刷に回す画像。A4 いっぱいに伸ばしても、ぼやけない大きさ */
export async function downloadQr(url: string, fileName: string): Promise<void> {
	const { toDataURL } = await import("qrcode");
	const link = document.createElement("a");
	link.href = await toDataURL(url, { margin: 4, width: 2048, errorCorrectionLevel: "Q" });
	link.download = fileName;
	link.click();
}
