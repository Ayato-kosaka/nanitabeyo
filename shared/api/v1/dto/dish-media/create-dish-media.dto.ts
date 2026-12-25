import {
	ArrayUnique,
	IsArray,
	IsBoolean,
	IsIn,
	IsInt,
	IsNumber,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	Min,
	ValidateIf,
	ValidateNested,
} from "class-validator";
import { SPONSOR_KINDS, type SponsorKind } from "../../../../domain/ads/disclosure";
import { CurrencyCodeWithPrice } from "../../currency-code";
import { Type } from "class-transformer";

/**
 * #1560 投稿と一緒に作るレビュー。
 *
 * `dishId` を持たないのは、**メディアと同じ dish に決まっている**から。
 * `createdDishMediaId` を持たないのは、**いま作るメディアの id が入る**から。
 * どちらもクライアントに決めさせると、取り違えたときに «別の料理へレビューが付く» を
 * サーバー側で検出できなくなる。
 */
export class CreateDishMediaReviewDto {
	/** コメント */
	@IsString()
	comment!: string;

	/** 言語コード (例: 'en', 'ja') */
	@IsString()
	languageCode!: string;

	/** 価格 (セント) */
	@IsOptional()
	@Type(() => Number)
	@IsNumber()
	priceCents?: number;

	/**
	 * ISO-4217 の通貨コード（3 文字）。**`priceCents` を入れるなら必須**。
	 * 形（#1599）と «価格があるなら通貨も要る»（#1774）の理由は、どちらも正本である
	 * `shared/api/v1/currency-code.ts` に書いてある。ここへ写さないこと。
	 */
	@CurrencyCodeWithPrice()
	currencyCode?: string;

	/** 評価 */
	@Type(() => Number)
	@IsNumber()
	@Min(1)
	@Max(5)
	rating!: number;
}

/** #2197 投稿の画面で案内した募集への参加 */
export class CreateDishMediaCampaignDto {
	/** ads.campaigns.id */
	@IsUUID()
	id!: string;

	/** «報酬を受け取らない» を選んだとき true。報酬の対象にしない。PR の表示は変わらない */
	@IsBoolean()
	isOptedOut!: boolean;
}

export class CreateDishMediaDto {
	/** 紐付ける料理 (dishes.id) */
	@IsUUID()
	dishId!: string;

	/** オブジェクトストレージのキー（例: gs://bucket/path.jpg） */
	@IsString()
	mediaPath!: string;

	/** メディア種別 */
	@IsIn(["image", "video"])
	mediaType!: "image" | "video";

	/** サムネイルパス（必須。IMAGE の場合は mediaPath と同じ値を渡す） */
	@IsString()
	thumbnailPath!: string;

	/** 動画の長さ（ミリ秒単位）。mediaType が video の場合に必須 */
	@ValidateIf((o) => o.mediaType === "video")
	@IsInt()
	@Min(0)
	videoDurationMs?: number;

	/**
	 * #1560 【設計】投稿と同時に作るレビュー。**同じトランザクションで書かれる。**
	 *
	 * ## なぜ足したか
	 *
	 * 投稿フローは `POST /v1/dish-media` → `POST /v1/dish-reviews` の 2 本に分かれており、
	 * 1 本目が成功して 2 本目が落ちると **dish_media だけが残る**。
	 * `GET /v1/users/me/dishes` の候補集合は want（reactions）と eaten（dish_reviews）の
	 * 2 系統しか無く、**dish_media を起点にした系統が無い**ため、その行は
	 * 一覧にもピンにも出ず、本人が到達する導線が消える。#1513 の「投稿を削除」でも消せない。
	 * ストレージに写真が残り続けるのに本人は見ることも消すこともできない状態になる（#1560）。
	 *
	 * ## 省略したときの意味
	 *
	 * 省略は「レビューを伴わない投稿を作る」ではなく、**従来どおりの 2 本立て**を指す。
	 * 既存の呼び出し側（他人のメディアへレビューを足す `review-from-media`、
	 * 写真なしの記録）は `POST /v1/dish-reviews` 単独のままで、この項目とは無関係。
	 */
	@IsOptional()
	@ValidateNested()
	@Type(() => CreateDishMediaReviewDto)
	review?: CreateDishMediaReviewDto;

	/** #2197 参加する募集。終わった募集・受け取りの登録が無い人の指定は無視し、投稿はそのまま作る */
	@IsOptional()
	@ValidateNested()
	@Type(() => CreateDishMediaCampaignDto)
	campaign?: CreateDishMediaCampaignDto;

	/** #2197 投稿者の申告（金銭・無償の提供・招待・依頼や指示）。1 つでもあれば PR と表示する */
	@IsOptional()
	@IsArray()
	@ArrayUnique()
	@IsIn(SPONSOR_KINDS, { each: true })
	sponsorKinds?: SponsorKind[];

	/**
	 * #2246 投稿者が選択した、店舗の料理。掲載が終了した料理と、料理の種類が異なる料理の指定は無視し、
	 * 投稿はそのまま作る。関連付けた結果は応答の menuItem で返す
	 */
	@IsOptional()
	@IsUUID()
	menuItemId?: string;
}
