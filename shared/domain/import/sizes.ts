/**
 * #2378 サイズを選択できる時間帯の引き継ぎ。表には時間帯の列が無いため、登録済みのサイズから引き継ぐ。
 *
 * 【設計】ランチとディナーで価格の違うサイズは、同じ名前で 2 件登録されている。名前だけで引き継ぐと、2 件が同じ時間帯になり、
 * 一方の時間帯でサイズを選択できなくなる。同じ名前の中の順（何番目か）で対応させる。書き出した表の順は、登録済みの並び順と同じである。
 */
import type { ServingSlot } from "../menu";

type Named = { name: string };
export type SizeSlot = Named & { servingSlot: ServingSlot | null };

/**
 * 変更した後のサイズに付ける時間帯。known は、登録済みのサイズ（並び順のとおり）。
 * 同じ名前のサイズの件数が変わり、どの時間帯のものかを決められない場合は null とし、呼び出し側は登録済みのサイズを変更しない
 */
export function inheritSizeSlots(
	sizes: readonly Named[],
	known: readonly SizeSlot[],
): readonly (ServingSlot | null)[] | null {
	const count = (rows: readonly Named[], name: string) => rows.filter((row) => row.name === name).length;
	const order = new Map<string, number>();
	const slots: (ServingSlot | null)[] = [];
	for (const { name } of sizes) {
		const same = known.filter((row) => row.name === name).map(({ servingSlot }) => servingSlot);
		const index = order.get(name) ?? 0;
		order.set(name, index + 1);
		const isUniform = same.every((slot) => slot === same[0]);
		if (!isUniform && count(sizes, name) !== same.length) return null;
		slots.push(isUniform ? (same[0] ?? null) : same[index]);
	}
	return slots;
}
