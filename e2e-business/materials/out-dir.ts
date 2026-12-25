import { join, resolve } from "node:path";

/** 出力先。設定（playwright.config.ts）からも読み込むため、試験の部品に依存しない */
export const OUT = resolve(process.env.MATERIALS_OUT ?? join(__dirname, "out"));
