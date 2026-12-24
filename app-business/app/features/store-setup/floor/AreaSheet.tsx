import type { FloorArea, StoreFloor } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Button, Field, FormStack, Input, Sheet, Stepper } from "../../../ui";
import { decorationMessages, floorMessages, issueMessages } from "./messages";
import { floorIssues, placeNew, type Decoration } from "./model";

const SIZES: Record<Decoration["kind"], { width: number; height: number }> = {
	entrance: { width: 120, height: 40 },
	wall: { width: 300, height: 20 },
	kitchen: { width: 260, height: 120 },
	toilet: { width: 110, height: 90 },
	register: { width: 110, height: 60 },
	plant: { width: 50, height: 50 },
};

/** 場所（1 階・2 階・テラス）の名前と広さ、入口や壁 */
export function AreaSheet({
	floor,
	area,
	onChange,
	onRemoved,
	onClose,
}: {
	floor: StoreFloor;
	area: FloorArea;
	onChange: (floor: StoreFloor) => void;
	onRemoved: () => void;
	onClose: () => void;
}) {
	const t = useT(floorMessages);
	const kindName = useT(decorationMessages);
	const issue = useT(issueMessages);
	const problem = floorIssues(floor).find((item) => item.id === area.id);
	const set = (patch: Partial<FloorArea>) =>
		onChange({ ...floor, areas: floor.areas.map((item) => (item.id === area.id ? { ...item, ...patch } : item)) });
	const inArea = floor.tables.filter((table) => table.areaId === area.id);
	// 置いてある物より小さくしない（図の外へ出て、触れなくなる）
	const smallest = {
		width: Math.max(300, ...inArea.map((table) => table.posX + table.width)),
		height: Math.max(300, ...inArea.map((table) => table.posY + table.height)),
	};
	const addDecoration = (kind: Decoration["kind"]) => {
		const taken = [
			...inArea.map((table) => ({ x: table.posX, y: table.posY, width: table.width, height: table.height })),
			...area.decorations,
		];
		const { boxes, height } = placeNew(1, SIZES[kind], taken, area);
		set({ height, decorations: [...area.decorations, { kind, ...boxes[0]!, label: null }] });
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("editArea")}
			footer={
				<Button variant="primary" onClick={onClose}>
					{t("done")}
				</Button>
			}>
			<FormStack>
				<Field label={t("areaName")} error={problem ? issue(problem.problem) : null}>
					<Input value={area.name} maxLength={50} onChange={(event) => set({ name: event.target.value })} />
				</Field>
				<div className="flex flex-wrap gap-3">
					<Field label={t("areaWidth")}>
						<Stepper
							min={smallest.width}
							max={5000}
							step={100}
							value={area.width}
							onChange={(width) => set({ width })}
						/>
					</Field>
					<Field label={t("areaHeight")}>
						<Stepper
							min={smallest.height}
							max={5000}
							step={100}
							value={area.height}
							onChange={(height) => set({ height })}
						/>
					</Field>
				</div>
				<Field label={t("decorations")} hint={t("decorationsHint")}>
					<div className="flex flex-wrap gap-2">
						{(Object.keys(SIZES) as Decoration["kind"][]).map((kind) => (
							<Button key={kind} onClick={() => addDecoration(kind)}>
								＋ {kindName(kind)}
							</Button>
						))}
					</div>
				</Field>
				{floor.areas.length > 1 && (
					<Button
						variant="quiet"
						className="self-start text-danger"
						disabledReason={inArea.length > 0 ? t("areaHasTables") : null}
						onClick={() => {
							onChange({ ...floor, areas: floor.areas.filter((item) => item.id !== area.id) });
							onRemoved();
						}}>
						{t("removeArea")}
					</Button>
				)}
			</FormStack>
		</Sheet>
	);
}
