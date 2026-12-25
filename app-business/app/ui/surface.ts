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
