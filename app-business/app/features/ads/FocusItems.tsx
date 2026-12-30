import type { CampaignList } from "@shared/contracts/ads";
import { MAX_FOCUS_ITEMS } from "@shared/domain/ads/campaign";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Checkbox, SearchField } from "../../ui";
import { searchKey } from "../menus/text";
import { adsMessages } from "./messages";

/** 検索しないときに並べる数 */
const SHOWN = 6;

/** 特に紹介してほしい料理。上限まで選ぶと、残りは選べなくなる */
export function FocusItems({
	items,
	value,
	onChange,
}: {
	items: CampaignList["menuItems"];
	value: readonly string[];
	onChange: (value: string[]) => void;
}) {
	const t = useT(adsMessages);
	const [text, setText] = useState("");
	// 開いた時点で選ばれていたもの。選ぶたびに並びが動くと、次に選ぶ行がずれる
	const [first] = useState(() => new Set(value));
	if (items.length === 0) return <p className="text-body text-ink-3">{t("focusEmpty")}</p>;
	const key = searchKey(text);
	const sorted = [...items.filter(({ id }) => first.has(id)), ...items.filter(({ id }) => !first.has(id))];
	const found = key === "" ? sorted : sorted.filter(({ name }) => searchKey(name).includes(key));
	const shown = found.slice(0, SHOWN);
	const kept = items.filter(({ id }) => value.includes(id) && !shown.some((item) => item.id === id));
	return (
		<div className="flex flex-col gap-2">
			{items.length > SHOWN && <SearchField label={t("searchItems")} value={text} onChange={setText} />}
			<ul>
				{[...kept, ...shown].map(({ id, name, sectionName }) => (
					<li key={id}>
						<Checkbox
							label={name}
							description={sectionName ?? undefined}
							checked={value.includes(id)}
							disabled={!value.includes(id) && value.length >= MAX_FOCUS_ITEMS}
							onChange={(isOn) => onChange(isOn ? [...value, id] : value.filter((other) => other !== id))}
						/>
					</li>
				))}
			</ul>
			{found.length === 0 && <p className="text-body text-ink-3">{t("noItemMatch")}</p>}
			{found.length > shown.length && (
				<p className="text-note text-ink-3">{t("moreItems", { n: found.length - shown.length })}</p>
			)}
		</div>
	);
}
