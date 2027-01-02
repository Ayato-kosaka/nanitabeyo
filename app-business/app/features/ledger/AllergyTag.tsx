import { useT } from "../../lib/i18n";
import { ledgerMessages } from "./messages";

/** アレルギー。お名前を出すすべての一覧で、同じ見た目にする。登録が無ければ何も出さない */
export function AllergyTag({ items }: { items: readonly string[] }) {
	const t = useT(ledgerMessages);
	if (items.length === 0) return null;
	return (
		<span className="rounded-s border border-allergy bg-allergy-bg px-1.5 py-px text-sub leading-[18px] font-bold text-allergy">
			{t("allergyLabel", { items: items.join("・") })}
		</span>
	);
}
