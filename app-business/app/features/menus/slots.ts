import type { ServingSlot } from "@shared/domain/menu";

/**
 * 提供の時間帯の選択肢。«ランチ・ディナー»（間の時間帯には提供しない）は、«終日» とは別の設定として扱う。
 * 選択肢に無いと、両方を指定した料理の設定が画面に «終日» と表示される。
 */
export const SLOT_CHOICES = {
	all: [],
	lunch: ["lunch"],
	dinner: ["dinner"],
	both: ["lunch", "dinner"],
} as const satisfies Record<string, readonly ServingSlot[]>;
export type SlotChoice = keyof typeof SLOT_CHOICES;
export const SLOT_KEYS = Object.keys(SLOT_CHOICES) as SlotChoice[];

export const slotChoiceOf = (slots: readonly ServingSlot[]): SlotChoice =>
	slots.length === 0 ? "all" : slots.length === 1 ? slots[0] : "both";
