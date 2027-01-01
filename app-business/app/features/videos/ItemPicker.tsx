import type { VideoMenuItem } from "@shared/contracts/storeVideos";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Checkbox, SearchField } from "../../ui";
import { searchKey } from "../menus/text";
import { videoMessages } from "./messages";

/** 検索しないときに並べる数 */
const SHOWN = 8;

/** 関連付ける料理。選択した料理は、検索しても先頭に表示したままにする */
export function ItemPicker({
	items,
	value,
	categoryName = null,
	error = null,
	onChange,
}: {
	items: readonly VideoMenuItem[];
	value: readonly string[];
	/** 投稿の料理の種類。決まっている場合は、選択できる料理の条件として示す */
	categoryName?: string | null;
	error?: string | null;
	onChange: (value: string[]) => void;
}) {
	const t = useT(videoMessages);
	const [text, setText] = useState("");
	// 開いた時点で選択されていた料理。操作のたびに並びが変わると、次に選択する行の位置がずれる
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
				description={item.sectionName ?? undefined}
				checked={value.includes(item.id)}
				onChange={(isOn) => onChange(isOn ? [...value, item.id] : value.filter((id) => id !== item.id))}
			/>
		</li>
	);
	return (
		<div role="group" aria-label={t("menuItems")} className="flex flex-col gap-2">
			<div className="flex flex-col">
				<span className="text-body font-semibold">{t("menuItems")}</span>
				<span className="text-note text-ink-3">
					{items.length === 0
						? t("menuItemsEmpty")
						: categoryName
							? t("menuItemsHintOf", { name: categoryName })
							: t("menuItemsHint")}
				</span>
			</div>
			{error && (
				<p role="alert" className="text-note font-semibold text-danger">
					{error}
				</p>
			)}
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
