/** #2194 ブラウザの名乗りを 「iPad の Safari」 のように短くする。順番に意味がある（Edge も Chrome を、Chrome も Safari を名乗る） */
const MACHINES: readonly [RegExp, string][] = [
	[/iPhone/, "iPhone"],
	[/iPad/, "iPad"],
	[/Android/, "Android"],
	[/CrOS/, "Chromebook"],
	[/Windows/, "Windows"],
	// iPad の Safari は、既定で Mac を名乗る。見分けがつかないので両方を書く
	[/Macintosh/, "Mac か iPad"],
	[/Linux/, "Linux"],
];
const BROWSERS: readonly [RegExp, string][] = [
	[/Edg/, "Edge"],
	[/FxiOS|Firefox/, "Firefox"],
	[/CriOS|Chrome/, "Chrome"],
	[/Safari/, "Safari"],
];
const find = (table: readonly [RegExp, string][], text: string) => table.find(([pattern]) => pattern.test(text))?.[1];

export function deviceLabel(userAgent: string | null): string | null {
	if (!userAgent) return null;
	const machine = find(MACHINES, userAgent);
	const browser = find(BROWSERS, userAgent);
	if (machine && browser) return `${machine} の ${browser}`;
	return machine ?? browser ?? null;
}
