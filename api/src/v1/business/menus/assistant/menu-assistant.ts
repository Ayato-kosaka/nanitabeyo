import type { MenuLanguage, Translations } from '@shared/domain/menu';
import type { ReadPage } from '@shared/domain/menuReading';

export type SourceText = { name: string; description: string | null };

/**
 * #2197 メニュー表の読み取りと翻訳。接続先を差し替える箇所はここだけ（選ぶのは menus.module.ts）。
 *
 * 【設計】どちらの処理も «店舗が確認する前の下書き» しか返さない。保存は呼んだ側が、
 * 店舗の入力を変えない規則（shared/domain/menu.ts の fillDrafts）を通して行う。
 */
export abstract class MenuAssistant {
  /** true なら見本の結果。画面に «お試し» と表示する */
  abstract readonly isSample: boolean;
  /** `page` は何枚目の写真か（見本が、写真ごとに違う結果を返すのに使う） */
  abstract readMenu(jpeg: Buffer, page: number): Promise<ReadPage>;
  /** texts と同じ順・同じ数で返す。訳せなかった言語は入らない */
  abstract translate(
    texts: readonly SourceText[],
    languages: readonly MenuLanguage[],
  ): Promise<Translations[]>;
}
