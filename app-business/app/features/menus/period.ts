import type { MenuSummary } from "@shared/contracts/menus";
import { getLocale, type Translate } from "../../lib/i18n";
import { formatDateShort } from "../../lib/time";
import type { menuMessages } from "./messages";

type Key = keyof (typeof menuMessages)["ja"];
/** «12/1（火）から 2/28（日）まで»。期間を決めていなければ空 */
export function periodText(
	{ validFrom, validUntil }: Pick<MenuSummary, "validFrom" | "validUntil">,
	t: Translate<Key>,
): string {
	const from = validFrom && formatDateShort(validFrom, getLocale());
	const until = validUntil && formatDateShort(validUntil, getLocale());
	if (from && until) return t("period", { from, until });
	if (from) return t("periodFrom", { from });
	return until ? t("periodUntil", { until }) : "";
}
