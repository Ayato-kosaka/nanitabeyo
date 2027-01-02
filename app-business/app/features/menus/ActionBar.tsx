import type { ComponentProps } from "react";
import { BottomBar } from "../../ui";

/** 画面の下に固定する操作の行（登録・保存・選択した料理への一括の操作） */
export const ActionBar = (props: Omit<ComponentProps<typeof BottomBar>, "isRaised" | "hasNav">) => (
	<BottomBar isRaised {...props} />
);
