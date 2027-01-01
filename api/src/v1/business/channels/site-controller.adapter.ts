import type {
  ChannelBooking,
  ChannelEvent,
  ChannelInventory,
} from '@shared/contracts/channels';
import type { ReservationStatus } from '@shared/domain/reservationStatus';

/** つながっている店 1 つぶん。config は相手ごとの設定（秘密の値は入れない） */
export type SiteLink = {
  connectionId: string;
  storeId: string;
  config: Record<string, unknown>;
};
export type SiteCatalog = {
  seatTypes: readonly { code: string; name: string }[];
  courses: readonly { code: string; name: string }[];
};
/** 店の側で変わった予約の «いまの姿»。version の小さいものは古いので捨ててよい */
export type SiteStatusUpdate = {
  externalId: string;
  version: number;
  status: ReservationStatus;
  startMs: number;
  partySize: number;
};

/**
 * 店の変更が、相手に反映されなかったと分かっている失敗。adapter が投げる。
 *
 * 投げる場合:
 * - 相手につながらない
 * - 相手が受け付けなかった。店が取り消しを戻したのに、予約ありに戻せない場合を含む。
 *   受け付けたことにすると、相手に残った «取り消し済み» を、客の取り消しと取り違える（channel-reconcile）
 *
 * 投げない場合（ほかの例外を投げる）:
 * - 返事が来ないなど、届いたかどうか分からない。
 *   届かなかったことにすると、届いていた店の変更を、客の変更と取り違える（channel-changes）
 */
export class SiteNotReached extends Error {}

/**
 * #2194 サイトコントローラーとのつなぎ目。相手の仕様が決まったら、これを継いだクラスを 1 ファイル書いて
 * channels.module.ts の SITE_ADAPTERS に足す（重複・順番・台帳・在庫の数え方は、ほかと同じものが動く）。
 *
 * 【設計】送る側は «いまの姿» だけを送る。届いたかどうか分からないときに同じものを送り直しても壊れない。
 * 投げた例外は、時間を置いて送り直す。例外の文に相手の返事を入れない（客の情報が混ざる）。
 */
export abstract class SiteControllerAdapter {
  abstract readonly code: string;
  /** 画面に出す名前 */
  abstract readonly name: string;
  /** mock は «お試し»。練習用の店でだけ選べる */
  abstract readonly mode: 'mock' | 'live';
  /** 相手の電文を共通の形に直す。読めなければ例外 */
  abstract parse(raw: unknown): ChannelEvent;
  /** 相手が持っている席の種類とコース。対応表の左側になる */
  abstract catalog(link: SiteLink): Promise<SiteCatalog>;
  abstract pushInventory(
    link: SiteLink,
    days: readonly ChannelInventory[],
  ): Promise<void>;
  abstract pushStatus(link: SiteLink, update: SiteStatusUpdate): Promise<void>;
  /**
   * 相手が持っている、`fromMs` 以降に来店する予約の «いまの姿»。取り消し済みも、相手が返すなら含める。
   * 台帳との照合に使う。通知と同じ番号・同じ revision で返すこと
   */
  abstract bookings(
    link: SiteLink,
    fromMs: number,
  ): Promise<readonly ChannelBooking[]>;
}

export const SITE_ADAPTERS = Symbol('SITE_ADAPTERS');
