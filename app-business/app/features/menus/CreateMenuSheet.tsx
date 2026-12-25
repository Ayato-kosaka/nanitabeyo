import type { MenuSummary } from "@shared/contracts/menus";
import { isOnePerKind, MENU_KINDS, type MenuKind } from "@shared/domain/menu";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, ChipGroup, Field, FormStack, Input, RadioList, Sheet } from "../../ui";
import { useMenuActions } from "./api";
import { menuMessages } from "./messages";

/** よくある見出し。空の画面から始めると、何から打てばよいか分からず手が止まる */
const COMMON_SECTIONS: Readonly<Record<MenuKind, readonly string[]>> = {
	regular: ["おすすめ", "前菜・サラダ", "焼き物", "揚げ物", "ごはん・麺", "デザート"],
	dinner: ["おすすめ", "前菜・サラダ", "焼き物", "揚げ物", "ごはん・麺", "デザート"],
	lunch: ["定食", "丼・麺", "セット", "追加"],
	drink: ["ビール", "サワー・ハイボール", "日本酒", "焼酎", "ワイン", "ソフトドリンク"],
	course: ["コース"],
	seasonal: ["おすすめ"],
	takeout: ["お弁当", "一品", "飲み物"],
};

export function CreateMenuSheet({
	isOpen,
	onClose,
	menus,
}: {
	isOpen: boolean;
	onClose: () => void;
	menus: readonly MenuSummary[];
}) {
	const t = useT(menuMessages);
	const { store } = useStore();
	const navigate = useNavigate();
	const { send, isBusy } = useMenuActions();
	const [kind, setKind] = useState<MenuKind>(menus.length === 0 ? "regular" : "lunch");
	const [name, setName] = useState<string | null>(null);
	const [from, setFrom] = useState<string>("sections");
	const [hasTried, setHasTried] = useState(false);
	// 通信が切れて押し直しても、2 つできない
	const id = useRef(crypto.randomUUID()).current;
	const shownName = name ?? t(`kind_${kind}`);
	const error = hasTried && shownName.trim() === "" ? t("needName") : null;

	const create = async () => {
		setHasTried(true);
		if (shownName.trim() === "") return;
		const result = menus.some((menu) => menu.id === from)
			? await send("POST", `/menus/${from}/copy`, { id, name: shownName })
			: await send("POST", "/menus", {
					id,
					name: shownName,
					kind,
					sections: from === "sections" ? COMMON_SECTIONS[kind] : [],
				});
		if (result.ok) void navigate(`/app/${store.id}/menus/${id}`);
	};
	const isCopy = menus.some((menu) => menu.id === from);
	return (
		<Sheet
			isOpen={isOpen}
			onClose={onClose}
			title={t("createTitle")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void create()}>
					{t("create")}
				</Button>
			}>
			<FormStack>
				{!isCopy && (
					<div className="flex flex-col gap-1.5">
						<span className="text-body font-semibold">{t("createKind")}</span>
						<ChipGroup
							label={t("createKind")}
							options={MENU_KINDS.map((value) => ({ value, label: t(`kind_${value}`) }))}
							value={kind}
							onChange={setKind}
						/>
						<p className="text-note text-ink-3">{t(isOnePerKind(kind) ? "createKindHint" : "createKindSeasonal")}</p>
					</div>
				)}
				<Field label={t("createName")} hint={t("createNameHint")} error={error} isRequired>
					<Input value={shownName} maxLength={100} onChange={(event) => setName(event.target.value)} />
				</Field>
				<div className="flex flex-col gap-1.5">
					<span className="text-body font-semibold">{t("createFrom")}</span>
					<RadioList
						label={t("createFrom")}
						value={from}
						onChange={(value) => {
							setFrom(value);
							const source = menus.find((menu) => menu.id === value);
							if (source) setKind(source.kind);
							if (source && name === null) setName(source.name);
						}}
						options={[
							{
								value: "sections",
								label: t("from_sections"),
								description: COMMON_SECTIONS[kind].join("・"),
							},
							{ value: "empty", label: t("from_empty") },
							...menus
								.filter((menu) => menu.itemCount > 0)
								.slice(0, 5)
								.map((menu) => ({
									value: menu.id,
									label: t("from_copy", { name: menu.name }),
									description: `${t(`kind_${menu.kind}`)} ${t("items", { n: menu.itemCount })}`,
								})),
						]}
					/>
				</div>
			</FormStack>
		</Sheet>
	);
}
