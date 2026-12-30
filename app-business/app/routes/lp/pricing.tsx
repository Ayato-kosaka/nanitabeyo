import { PRICING } from "../../features/lp/pricing";
import { Moved, movedMeta } from "../../features/lp/Moved";
import type { RouteHandle } from "../../root";

const TITLE = "料金";
const TO = PRICING ? "/#price" : "/#contact";
export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta = () => movedMeta("/pricing", TITLE, TO);

export default function LpPricing() {
	return <Moved title={TITLE} to={TO} />;
}
