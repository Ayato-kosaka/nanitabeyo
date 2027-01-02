/**
 * 席の種類とコースに、客やスタッフが縮めて言う名前を足す。«テーブル席» は «テーブルで»、
 * «おまかせ 8 品コース» は «おまかせコースで»。
 * 短すぎる言い方は、ほかの言葉に当たるので足さない。2 つ以上に当てはまる言い方も足さない
 * （«おまかせで» が 5 品と 8 品のどちらか分からないときは、黙って選ばずに聞く）
 */
export function withSpokenNames<T extends { name: string }>(
	rows: readonly T[],
	tail: RegExp,
): (T & { aliases: string[] })[] {
	const shorter = ({ name }: T): string[] => {
		const uncounted = name.replace(/\s*[0-9０-９]+\s*品\s*(?:の)?/, "").trim();
		const ways = [name.replace(tail, ""), uncounted, uncounted.replace(tail, "")];
		return [...new Set(ways.map((way) => way.trim()))].filter(
			(way) => way !== name && way.length >= 2 && way !== "コース",
		);
	};
	const all = rows.flatMap((row) => [row.name, ...shorter(row)]);
	const isShared = (way: string) => all.filter((x) => x === way).length > 1;
	return rows.map((row) => ({ ...row, aliases: shorter(row).filter((way) => !isShared(way)) }));
}

/** 登録した席の種類を、聞き取りに渡す形にする */
export const spokenSeatTypes = (rows: readonly { id: string; name: string }[]) =>
	withSpokenNames(
		rows.map(({ id, name }) => ({ id, name })),
		/(?:の)?(?:お)?席$/,
	);

/** 登録したコースを、聞き取りに渡す形にする。品数は名前から読む */
export const spokenCourses = (rows: readonly { id: string; name: string; priceAmount: number | null }[]) =>
	withSpokenNames(
		rows.map(({ id, name, priceAmount }) => ({
			id,
			name,
			itemCount: Number(/(\d+)\s*品/.exec(name)?.[1]) || null,
			priceAmount,
		})),
		/(?:の)?コース$/,
	);
