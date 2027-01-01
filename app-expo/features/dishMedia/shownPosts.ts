/**
 * 開いた時点の並びから、削除・ブロックされたものを除く。元の並びを残すため、ブロックを取り消すと同じ位置に戻る。
 * 除くものが無ければ、同じ配列を返す。
 */
export function withoutDeleted<T>(pinned: T[], isDeleted: (item: T) => boolean): T[] {
	return pinned.some(isDeleted) ? pinned.filter((item) => !isDeleted(item)) : pinned;
}

/**
 * 開いた時点の並びでの位置 `position` を、表示中の並び `shown` での位置に直す。
 * その位置のものが消えていれば次のもの、次も無ければ最後のものにする。
 */
export function shownIndexOf<T>(pinned: T[], position: number, shown: T[]): number {
	const indexes = new Map(shown.map((item, index) => [item, index]));
	for (const item of pinned.slice(position)) {
		const index = indexes.get(item);
		if (index !== undefined) return index;
	}
	return Math.max(0, shown.length - 1);
}
