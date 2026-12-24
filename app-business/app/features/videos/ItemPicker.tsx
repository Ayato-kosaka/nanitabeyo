import type { VideoMenuItem } from "@shared/contracts/storeVideos";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Checkbox, SearchField } from "../../ui";
import { searchKey } from "../menus/text";
import { videoMessages } from "./messages";

/** 検索しないときに並べる数 */
const SHOWN = 8;

/** 関連付ける品目。選んだものは、検索しても消えずに先頭に残る */
export function ItemPicker({
	items,
	value,
	onChange,
}: {
	items: readonly VideoMenuItem[];
	value: readonly string[];
	onChange: (value: string[]) => void;
}) {
	const t = useT(videoMessages);
	const [text, setText] = useState("");
	// 開いた時点で選ばれていたもの。押すたびに並びが動くと、次に押す行がずれる
	const [first] = useState(() => new Set(value));
	const key = searchKey(text);
	const sorted = [...items.filter((item) => first.has(item.id)), ...items.filter((item) => !first.has(item.id))];
	const found = key === "" ? sorted : sorted.filter((item) => searchKey(item.name).includes(key));
	const shown = found.slice(0, Math.max(SHOWN, first.size));
	const kept = value.filter((id) => !shown.some((item) => item.id === id));
	const row = (item: VideoMenuItem) => (
		<li key={item.id}>
			<Checkbox
				label={item.name}
				description={item.menuName}
				checked={value.includes(item.id)}
				onChange={(isOn) => onChange(isOn ? [...value, item.id] : value.filter((id) => id !== item.id))}
			/>
		</li>
	);
	return (
		<div role="group" aria-label={t("menuItems")} className="flex flex-col gap-2">
			<div className="flex flex-col">
				<span className="text-body font-semibold">{t("menuItems")}</span>
				<span className="text-note text-ink-3">{t(items.length === 0 ? "menuItemsEmpty" : "menuItemsHint")}</span>
			</div>
			{items.length > SHOWN && <SearchField label={t("searchItems")} value={text} onChange={setText} />}
			{items.length > 0 && (
				<ul>
					{items.filter((item) => kept.includes(item.id)).map(row)}
					{shown.map(row)}
				</ul>
			)}
			{items.length > 0 && found.length === 0 && <p className="text-body text-ink-3">{t("noItemMatch")}</p>}
			{found.length > shown.length && (
				<p className="text-note text-ink-3">{t("moreItems", { n: found.length - shown.length })}</p>
			)}
		</div>
	);
}
