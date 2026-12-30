import { Moved, movedMeta } from "../../features/lp/Moved";
import type { RouteHandle } from "../../root";

const TITLE = "機能一覧";
const TO = "/#functions";
export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta = () => movedMeta("/features", TITLE, TO);

export default function LpFeatures() {
	return <Moved title={TITLE} to={TO} />;
}
