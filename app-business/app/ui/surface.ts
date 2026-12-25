import { createContext, useContext, type ReactNode } from "react";

/**
 * #2242 部品がどこに置かれているか。
 *
 * 【設計】page = 画面の地の上、panel = 白い面の中、plain = 台帳の右の面・横から出る面・窓の中。
 * 一覧・表・見出しのまとまりは、これを見て枠を付けるかを決める。画面ごとに枠を書かない。
 */
export type Surface = "page" | "panel" | "plain";
export const SurfaceContext = createContext<Surface>("plain");
export const useSurface = () => useContext(SurfaceContext);

/** 画面の外枠（shell）が渡す、上の階層と区分のタブ。Page が題の上下に描く */
export type Crumb = { label: string; to?: string };
export type PageFrame = {
	crumbs: readonly Crumb[];
	tabs?: ReactNode;
};
export const PageFrameContext = createContext<PageFrame | null>(null);
export const usePageFrame = () => useContext(PageFrameContext);

/** 入力が中心の画面か（Page の width="form"）。面は本文の幅いっぱいに置き、見出しを左、入力を右に分ける */
export const FormPageContext = createContext(false);
export const useIsFormPage = () => useContext(FormPageContext);

/** 白い面の枠。Panel・一覧・表・カードが同じものを使う */
export const FRAME = "rounded-l border border-line bg-surface";

/**
 * 選ぶ部品（絞り込み・人数・時刻・日付・卓・表示の単位）の «選択中»。淡い青の地・青の枠・青の太字の 1 種類だけにする。
 * 青の塗りは «次に押すボタン» を表すため、選択中には使わない。
 */
export const CHOSEN = "border-link bg-link-tint font-bold text-link hover-fine:bg-link-tint";
/** 同じ見た目を、Radix の data-state で付けるとき */
export const CHOSEN_ON =
	"data-[state=on]:border-link data-[state=on]:bg-link-tint data-[state=on]:font-bold data-[state=on]:text-link";

/** 一覧の絞り込みと、区分のタブの下に置く 2 段目の切り替え。条件の行のボタンと同じ高さと枠にする */
export const SOFT =
	"inline-flex min-h-control-s items-center justify-center rounded-m border border-line-btn bg-surface px-3 text-data font-medium text-ink-2 whitespace-nowrap hover-fine:bg-quiet disabled:text-ink-disabled";
