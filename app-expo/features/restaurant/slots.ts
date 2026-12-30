import type { ReactNode } from "react";
import type { RestaurantHeroMedia } from "@/features/restaurant/components/RestaurantHero";

/** 下に固定する主ボタンを «予約» にする。渡さない店では «電話する» / «経路を見る» のまま */
export type RestaurantReservationSlot = {
	/** 翻訳済みのボタンの文字（«予約する» など） */
	label: string;
	onPress: () => void;
};

/**
 * #2194 店のページの追加区画。
 *
 * 【設計】予約・メニュー・クーポン・写真集は、店が使い始めるまで 1 件もデータが無い。
 * 置き場と順番だけをここで決め、**データがある店でだけ** 画面（ルート）が渡す。
 *
 * - 何も渡さなければ、見た目は追加区画が無いのと同じ（見出しも線も «準備中» も出さない）
 * - 区画（`reward`・`availability`・`support` 以外の ReactNode）は `RestaurantSection` で包んで渡す。
 *   中身が無いときは包みごと `null` にする
 * - 取得は画面側のフックで行い、ここへは描くものだけを渡す
 *   （表示部品が API を呼ぶ部品を import すると、この画面のテストが起動できなくなる）
 */
export type RestaurantDetailSlots = {
	reservation?: RestaurantReservationSlot | null;
	/** 店が公開した写真・動画。先頭に並び、その後ろに利用者の投稿が続く */
	photos?: readonly RestaurantHeroMedia[];
	/** 店名・評価のすぐ下、空席の前。投稿が報酬の対象になる店だけ（#2280） */
	reward?: ReactNode;
	/** 店名・評価のすぐ下。今日の空席など、いま行けるかを 1〜2 行で */
	availability?: ReactNode;
	/** 住所・連絡先の後ろ。いま出しているお知らせがある店だけ */
	news?: ReactNode;
	/** お知らせの後ろ。使えるクーポンが 1 枚以上ある店だけ */
	coupons?: ReactNode;
	/** クーポンの後ろ、みんなの投稿の前。公開済みの品が 1 つ以上ある店だけ */
	menu?: ReactNode;
	/** メニューの後ろ。店が選んで並べた動画（店の公式の投稿・客の投稿） */
	videos?: ReactNode;
	/** みんなの投稿の後ろ。紹介文・設備・支払方法 */
	about?: ReactNode;
	/** 紹介文・設備の後ろ。応援を受け付けていて、報酬の無い店だけ（#2280） */
	support?: ReactNode;
};
