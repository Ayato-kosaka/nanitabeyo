import type { SetupStatus } from "@shared/contracts/stores";

export type StepProps = {
	storeId: string;
	timeZone: string;
	setup: SetupStatus;
	/** 入れ終わった。次の 1 つへ進む */
	onDone: () => void;
};
