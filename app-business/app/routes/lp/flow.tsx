import { Moved, movedMeta } from "../../features/lp/Moved";
import type { RouteHandle } from "../../root";

const TITLE = "ご利用の流れ";
const TO = "/#flow";
export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta = () => movedMeta("/flow", TITLE, TO);

export default function LpFlow() {
	return <Moved title={TITLE} to={TO} />;
}
