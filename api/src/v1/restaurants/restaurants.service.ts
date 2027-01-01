// api/src/v1/restaurants/restaurants.service.ts
//
// ❶ Service for restaurants domain - business logic
// ❷ Following the pattern from dish-media/dish-media.service.ts
// ❸ Handles Google Place API integration, restaurant creation/search, dish media queries

import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AppLoggerService } from '../../core/logger/logger.service';
import { ExternalApiService } from '../../core/external-api/external-api.service';
import { Prisma } from '../../../../shared/prisma/client';
import {
  QueryRestaurantsDto,
  CreateRestaurantDto,
  CreateRestaurantDraftDto,
  QueryRestaurantDishMediaDto,
  QueryRestaurantsByGooglePlaceIdDto,
} from '@shared/v1/dto';
import {
  QueryRestaurantsResponse,
  CreateRestaurantResponse,
  CreateRestaurantDraftResponse,
  QueryRestaurantDishMediaResponse,
  QueryRestaurantsByGooglePlaceIdResponse,
  GetRestaurantByIdResponse,
  GetRestaurantOpeningHoursResponse,
  GetRestaurantProfileResponse,
  ErrorCode,
} from '@shared/v1/res';
import { RestaurantsRepository } from './restaurants.repository';
import { DishesRepository } from '../dishes/dishes.repository';
import { DishMediaService } from '../dish-media/dish-media.service';
import { DishMediaRepository } from '../dish-media/dish-media.repository';
import { LocationsService } from '../locations/locations.service';
import { RestaurantsAssembler } from './restaurants.assembler';
import { isFoodAndDrinkPlaceForUser } from '../../../../shared/utils/google_places_restaurant_type';
import { google } from '@googlemaps/places/build/protos/protos';
import { PrismaRestaurants } from '../../../../shared/converters/convert_restaurants';
// #1780 店の代替画像（dish_media サムネイル）の入力型
import type { ThumbnailUrlSource } from '../dish-media/dish-media-thumbnail';
import {
  diffConfirmedRestaurantValues,
  signRestaurantDraftToken,
  verifyRestaurantDraftToken,
  type ConfirmedRestaurantValues,
  type RestaurantDraftTokenPayload,
} from './restaurant-draft.token';
import { env } from '../../core/config/env';
import {
  buildDisplayAddress,
  countryNameFromCode,
  extractCountryName,
} from './restaurant-display-address';
// #1666 «どの出所を採るか» と «曜日ごとの並べ方» は判定側と同じ 1 実装を使う
import {
  buildHoursExceptionDays,
  buildWeeklyOpeningHours,
  minutesToHhMm,
  usedHoursSources,
  type RestaurantOpeningHourRow,
  type WeeklyOpeningHoursDay,
} from '../../../../shared/utils/openingHours';
import { timeColumnToMinutes } from './restaurant-opening-status';
import { buildRestaurantProfile } from './restaurant-profile';
import { isManagedByStore } from './managed-store';

/** 店のページに «ふだんと違う日» を何日先まで出すか */
const EXCEPTION_DAYS = 60;
/** 店ごとの時差はまだ持っていない（shared/utils/openingHours の注記）。日本の日付で «今日» を決める */
const jstDate = (now: Date) =>
  new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
const toSpan = (span: WeeklyOpeningHoursDay['spans'][number]) => ({
  opensAt: minutesToHhMm(span.opensAtMinutes),
  closesAt: minutesToHhMm(span.closesAtMinutes),
  crossesMidnight: span.crossesMidnight,
});

@Injectable()
export class RestaurantsService {
  constructor(
    private readonly repo: RestaurantsRepository,
    private readonly assembler: RestaurantsAssembler,
    private readonly externalApi: ExternalApiService,
    private readonly prisma: PrismaService,
    private readonly logger: AppLoggerService,
    private readonly dishesRepository: DishesRepository,
    private readonly dishMediaService: DishMediaService,
    private readonly dishMediaRepository: DishMediaRepository,
    private readonly locationsService: LocationsService,
  ) {}

  /* ------------------------------------------------------------------ */
  /*  共通ヘルパー                                                       */
  /* ------------------------------------------------------------------ */

  /**
   * Google Place ID から既存レストランを検索する
   * - トランザクションの扱いは既存実装に合わせて PrismaService 側に委譲
   */
  private async findRestaurantByGooglePlaceId(
    googlePlaceId: string,
  ): Promise<PrismaRestaurants | null> {
    return this.prisma.withTransaction((tx: Prisma.TransactionClient) =>
      this.repo.findRestaurantByGooglePlaceId(tx, googlePlaceId),
    );
  }

  /**
   * #1780 【設計】**`image_path` を持たない店の «顔» を dish_media サムネイルで埋める。**
   *
   * #1793 で Google の写真の複製をやめたので、これ以降に作られる店の `image_path` は
   * 必ず null になる。何もしないと **新しい店は全部«画像なし»** で、店詳細・店名検索・
   * 保存済み店・地図ピンが空の枠を描く（#1780 完了条件 4）。
   *
   * ⚠️ **1 クエリでまとめて引く。** ここを店ごとに引くと、店名検索や近隣一覧が
   *    店の数だけクエリを撃つ（N+1）。`image_path` を持つ店は代替が要らないので
   *    最初から問い合わせない。
   */
  private async fetchFallbackThumbnails(
    // #1779 使うのは id と image_path だけ。落とす列（image_url / plus_code）を
    // 読まない呼び出し元からも渡せるよう、必要な 2 列だけを要求する。
    restaurants: Pick<PrismaRestaurants, 'id' | 'image_path'>[],
    /** #2402 見る人。ブロックの関係にある人の投稿を、店の画像に使わない */
    viewerId: string | undefined,
  ): Promise<Map<string, ThumbnailUrlSource>> {
    const ids = restaurants.filter((r) => !r.image_path).map((r) => r.id);
    if (ids.length === 0) return new Map();

    return this.prisma.withTransaction((tx: Prisma.TransactionClient) =>
      this.dishMediaRepository.findFallbackThumbnailsByRestaurantIds(
        tx,
        ids,
        viewerId,
      ),
    );
  }

  /**
   * レストランのレビュー / 入札メタ情報を取得
   * - 既存実装同様、トランザクションは個別に実行（挙動を変えない）
   */
  private async fetchRestaurantMeta(
    restaurantId: string,
  ): Promise<CreateRestaurantResponse['meta']> {
    const reviewStats = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.repo.getRestaurantReviewStats(tx, restaurantId),
    );
    const bidStats = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.repo.getRestaurantBidStats(tx, restaurantId),
    );

    return {
      reviewCount: reviewStats.reviewCount,
      averageRating: reviewStats.averageRating,
      totalCents: bidStats.totalCents,
      maxEndDate: bidStats.maxEndDate
        ? bidStats.maxEndDate.toISOString()
        : null,
    };
  }

  /**
   * Google Place のローカル言語コードを解決する
   * - 仕様により、ここでの異常は素の Error を投げる挙動を維持（エラーハンドリング方針は今は変えない）
   */
  private async resolveRestaurantLanguage(googlePlaceId: string): Promise<{
    languageCode: string;
    placeDetailForLocalLang: google.maps.places.v1.IPlace;
  }> {
    try {
      const fieldMask = 'addressComponents,types';
      const placeDetailForLocalLang = await this.externalApi.callPlaceDetails(
        fieldMask,
        googlePlaceId,
        'en',
      );

      if (!placeDetailForLocalLang.addressComponents) {
        throw new Error(
          'No address components for restaurant language code detection',
        );
      }

      const languageCode = this.locationsService.resolveLocalLanguageCode(
        placeDetailForLocalLang.addressComponents,
      );

      return { languageCode, placeDetailForLocalLang };
    } catch (error) {
      // 既存挙動を維持：ここでは HttpException ではなく Error
      throw new Error(
        'Failed to determine restaurant language code: ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * Place の types から飲食店かどうかを判定し、NG の場合は 422 を投げる
   */
  private ensureIsFoodAndDrink(
    placeDetailForLocalLang: google.maps.places.v1.IPlace,
    googlePlaceId: string,
  ): void {
    if (
      !isFoodAndDrinkPlaceForUser({
        types: placeDetailForLocalLang.types ?? [],
      })
    ) {
      throw new UnprocessableEntityException({
        code: ErrorCode.PLACE_NOT_FOOD_AND_DRINK,
        message:
          'The specified Google Place is not a restaurant or food & drink venue.',
        data: {
          googlePlaceId,
          types: placeDetailForLocalLang.types ?? [],
        },
      });
    }
  }

  /**
   * レストラン作成用に Place 詳細を取得し、必須フィールドをバリデーションする
   * - 不足フィールドがあれば Error を投げる（既存挙動を維持）
   * #1780 Google 写真の自社 Storage 保存をやめたため、photos は fieldMask から外し必須にもしない
   */
  private async fetchAndValidatePlaceDetail(
    googlePlaceId: string,
    languageCode: string,
  ): Promise<google.maps.places.v1.IPlace> {
    // #1780 ⚠️ **保存しない値を要求しない。**
    // `plusCode` は保存もしなければ読み手も 1 つも無いので落とした。
    // `addressComponents` は残す。保存はしないが、確認ページの初期値
    // （表示用住所・国・州）を **その場で組み立てる**ために要る。
    const fieldMask = [
      'id',
      'displayName',
      'location',
      'addressComponents',
    ].join(',');

    const placeDetail = await this.externalApi.callPlaceDetails(
      fieldMask,
      googlePlaceId,
      languageCode,
    );

    // 必須フィールドの存在チェック（型だけでなく値も確認）
    const missingFields: string[] = [];

    if (!placeDetail.id) missingFields.push('id');
    if (!placeDetail.displayName?.text) missingFields.push('displayName.text');
    if (typeof placeDetail.location?.latitude !== 'number')
      missingFields.push('location.latitude');
    if (typeof placeDetail.location?.longitude !== 'number')
      missingFields.push('location.longitude');
    if (!placeDetail.addressComponents) missingFields.push('addressComponents');

    if (missingFields.length > 0) {
      // ここは既存実装同様、詳細な place をログに出している（PII 対応は別課題として後回し）
      this.logger.error('InvalidPlaceData', 'createRestaurant', {
        placeId: placeDetail.id || 'unknown',
        missingFields,
        place: JSON.stringify(placeDetail),
      });
      throw new Error(
        `Invalid place data - missing fields: ${missingFields.join(', ')}`,
      );
    }

    return placeDetail;
  }

  /**
   * restaurants テーブルにレコードを登録
   * - Prisma.restaurantsCreateInput を利用し、id など DB が付与する値は指定しない
   * #1780 Google 写真の自社 Storage 保存をやめたため、image_path は常に null で作成する
   */
  private async createRestaurantRecord(params: {
    googlePlaceId: string;
    languageCode: string;
    placeDetail: google.maps.places.v1.IPlace;
    /**
     * #1671 確認ページでユーザーが確定させた値。
     * **これが渡されたときは Google の値ではなくこちらを保存する**（それがこの機能の目的）。
     */
    confirmed?: ConfirmedRestaurantValues;
  }): Promise<PrismaRestaurants> {
    const { googlePlaceId, languageCode, placeDetail, confirmed } = params;

    const restaurantData: Prisma.restaurantsCreateInput = {
      google_place_id: googlePlaceId,
      /*
        #1671 完了条件「確認された値が `created_by_source='user'` で保存される」。

        ⚠️ **DB の DEFAULT に頼らず、ここで明示する。**
        列は `NOT NULL DEFAULT 'user'`（20260827T0000）なので、書かなくても結果は同じである。
        それでも書くのは、この経路が «ユーザーが作った行» であることが
        **コードから読めない**状態を残さないためで、既定値を変える migration が
        将来入ったときに、アプリ製の行の意味が黙って変わるのを防ぐ。

        ⚠️ `created_by_source` は **その行を誰が作ったかという不変の履歴**である
        （migration のコメント）。同期（`9_1`）が作る行は 'pipeline'。ここを
        取り違えると、ユーザーの店が同期の上書き対象へ落ちる（#1643 の事故）。
      */
      created_by_source: 'user',
      // バリデーション済みのため非 null アサーション
      name: confirmed?.name ?? placeDetail.displayName!.text!,
      name_language_code: languageCode,
      latitude: confirmed?.latitude ?? placeDetail.location!.latitude!,
      longitude: confirmed?.longitude ?? placeDetail.location!.longitude!,
      // #1671 パイプライン製の行が空のとき、確認ページを通ったときだけ埋める。
      // ⚠️ «62 万行が空» は実測では成り立っていない（2026-09-05: address 99.73% /
      //    country_code 100.00% が充填済み）。空きは 0.27% 程度である。
      // 確認ページを通ったときだけ、ユーザーが確認した値で埋める。
      // ⚠️ 確認を通っていない経路（draftToken なし）では **触らない**。
      //    Google の値を «確認済み» の顔で入れないため（それがこのチケットの主旨）。
      ...(confirmed
        ? {
            address: confirmed.address,
            country_code: confirmed.countryCode,
            // #1671 料理の命名（現地言語の解決）に使う。確認ページを通ったときだけ入れる
            subterritory_code: confirmed.subterritoryCode,
          }
        : {}),
      // #1779 `image_url` は **2026-09-24 に列ごと削除した**（migration 20260924T0100）。
      image_path: null,
      /*
        #1780 【設計】**Google 由来の生データ（addressComponents / plusCode）を保存しない。**

        #843 §4 の方針そのもの。ここは «取得はする / 保存はしない» に変えた。
        `addressComponents` は上の `confirmed` を作るために **その場で使う**が、
        列（address / country_code / subterritory_code）へ畳んだあとは捨てる。

        ⚠️ **これで «情報が減る» ことはない。** 実測で、アプリが
        `address_components` から読んでいるのは «国 / 州 / 表示用住所» の 3 つだけで、
        いずれも列に入っている。しかも dev の 621,974 店のうち 619,498 店
        （99.60%）は元から `address_components` が空で、**その 99.60% が
        既に列だけで動いている**（#1850 の命名 / #1869 の通貨）。
        新規店をその 99.60% と同じ形にするだけである。

        ⚠️ `plus_code` は **読み手が 1 つも無い**（API レスポンス型にも app-expo にも
        参照ゼロ。2026-09-05 に grep で確認）。保存をやめて失うものは無い。

        **2026-09-24 に列ごと削除した**（migration 20260924T0100）。
      */
      // created_at は DB デフォルトがあれば省略可能だが、既存互換のため残す
      created_at: new Date(),
    };

    return this.prisma.withTransaction((tx: Prisma.TransactionClient) =>
      this.dishesRepository.createOrGetRestaurant(
        tx,
        restaurantData,
        googlePlaceId,
      ),
    );
  }

  /* ------------------------------------------------------------------ */
  /* POST /v1/restaurants/draft (#1671 確認ページの下読み)                */
  /* ------------------------------------------------------------------ */

  /**
   * #1671 既にある店の «確認ページの初期値» を、**自社 DB だけ**から組み立てる。
   * Google は 1 回も叩かない（→ `createRestaurantDraft` の冒頭コメント）。
   */
  private buildDraftFromExistingRestaurant(
    existing: PrismaRestaurants,
  ): CreateRestaurantDraftResponse {
    /*
      #1779 【設計】**既存店の下読みは «列だけ» から作る。**

      ここは長く `existing.address_components` を «列が空のときの保険» として読み、
      `buildDisplayAddress` / `extractLocationCodes` に通していた。その列は
      Google 由来の住所そのもので、Places ToS 3.2.3 により保持できないので落とす。

      ⚠️ **保険を外すと失うものがある。** dev 実測（2026-09-24 / run 35963398137）:

      | 失うもの | 行数 | 落ちた先 |
      | --- | ---: | --- |
      | 住所の初期値 | 1,675（0.27%） | 空欄。ユーザーが 1 から書く |
      | 国コード | 12 | null。料理の命名が `'en'` へ落ちる |
      | 州（言語が変わる 7 か国のみ） | 27 | null。その国の第 1 言語が使われる |

      ⚠️ **オープンデータでは埋まらない**ことも実測済み。catalog 側で住所が空の
      1,666 行は全部 `existing_pg`（= この行自身）が出所で、自分を出所にして
      回る閉じた輪になっていた。埋まるのは確認ページをユーザーが通ったとき
      （`fillMissingAddress`）だけである。

      ⚠️ **`addressComponentsJson` はトークンの形として残す**（`'[]'` を入れる）。
      署名済みトークンの検証が形で決まるため、デプロイ前に発行されたトークンを
      落とさないためである。中身はもう使わない。
    */
    // ⚠️ **`?? null` を省かない。** トークンの形は `subterritoryCode` が
    //    «null または string» であることを要求する（`isSignedPayloadShape`）。
    //    列が `undefined` で来ると `JSON.stringify` がキーごと落とし、
    //    **署名は通るのに検証で «invalid or expired» になる**（作成が 400 で落ちる）。
    //    以前は `|| derived.subterritoryCode` が undefined を null へ潰していた。
    const countryCode = existing.country_code ?? null;
    const subterritoryCode = existing.subterritory_code ?? null;
    const address = existing.address || '';

    const payload: RestaurantDraftTokenPayload = {
      googlePlaceId: existing.google_place_id,
      name: existing.name,
      nameLanguageCode: existing.name_language_code,
      latitude: existing.latitude,
      longitude: existing.longitude,
      addressComponentsJson: '[]',
      plusCodeJson: null,
      address,
      countryCode,
      subterritoryCode,
    };

    this.logger.debug('RestaurantDraftFromExisting', 'createRestaurantDraft', {
      restaurantId: existing.id,
      googlePlaceId: existing.google_place_id,
    });

    // #1779 国名は ICU（`Intl.DisplayNames`）で出す。
    //
    // ⚠️ **取れなかったことを «見えるように» する。** runtime が小さい ICU で
    //    組まれていると国名が 1 件も出ず、画面は `JP` とだけ表示する。壊れてはいない
    //    ので誰も報告せず、**オーナーが踏むまで気づけない**形になる
    //    （CLAUDE.md「見えないものは «無い» ではない」）。
    //    国コードは自社パイプラインが入れた ISO なので、ここは通常 0 件である。
    const countryName = countryNameFromCode(
      countryCode,
      existing.name_language_code,
    );
    if (countryCode && !countryName) {
      this.logger.warn('CountryNameNotResolved', 'createRestaurantDraft', {
        restaurantId: existing.id,
        countryCode,
        nameLanguageCode: existing.name_language_code,
      });
    }

    return {
      draft: {
        googlePlaceId: payload.googlePlaceId,
        name: payload.name,
        nameLanguageCode: payload.nameLanguageCode,
        latitude: payload.latitude,
        longitude: payload.longitude,
        addressComponents: [],
        address,
        countryCode,
        // #1779 国名は `country_code` 列から ICU で出す。Google の longText に頼らない
        countryName,
      },
      draftToken: signRestaurantDraftToken(
        payload,
        env.SUPABASE_JWT_SECRET,
        Date.now(),
      ),
    };
  }

  /**
   * #1671 【設計】**店を作らずに、確認ページへ出す値だけを返す。**
   *
   * `createRestaurant` の «Google から取るところ» と同じ手順を踏むが、DB へは一切書かない。
   * 返す `draftToken` に Google 由来の既定値を署名して封じてあるので、
   * 続く `POST /v1/restaurants` は **Google を 1 回も叩かずに**
   * 「ユーザーが既定値を書き換えたか」を判定できる（→ `restaurant-draft.token.ts`）。
   *
   * ⚠️ **Google の呼び出し回数は増えない。** 従来 `createRestaurant` が行っていた
   * 2 回（言語判定・詳細取得）が、そのままここへ前倒しされるだけである。
   * ユーザーがキャンセルした場合は、従来なら «作られてしまっていた行» が減る。
   */
  async createRestaurantDraft(
    dto: CreateRestaurantDraftDto,
  ): Promise<CreateRestaurantDraftResponse> {
    /*
     * ⚠️ **既にある店なら Google を 1 回も叩かない。**
     *
     * #1671 で «住所が空の既存店も確認ページへ回す» ようにしたが、素朴に実装すると
     * この下読みが走り、**それまで 0 回だった経路へ Place Details が 2 回**（#1781 の
     * ⑥ Essentials + ⑦ Pro）増える。«ほぼ全部が住所空» という当初の想定は実測では
     * 誤りだった（2026-09-05: address は 99.73% が充填済み）が、**この節の結論は
     * 変わらない**。既存店の下読みで Google を叩けば «POI を押すたびに 2 回» になり、
     * それは住所が空かどうかと無関係だからである。#1781 の実測では ④⑥⑦ 合計で月 3,887 回、
     * Pro の無料枠は月 5,000 回しかないため、**#843 の趣旨に反して課金が始まりうる**。
     *
     * 既にある店の名前・座標は**自社 DB に入っている**。足りないのは住所で、それは
     * ユーザーが確認画面で入れる。**Google に聞く理由が無い。**
     */
    const existing = await this.findRestaurantByGooglePlaceId(
      dto.googlePlaceId,
    );
    if (existing) {
      return this.buildDraftFromExistingRestaurant(existing);
    }

    const { languageCode, placeDetailForLocalLang } =
      await this.resolveRestaurantLanguage(dto.googlePlaceId);

    this.ensureIsFoodAndDrink(placeDetailForLocalLang, dto.googlePlaceId);

    let placeDetail: google.maps.places.v1.IPlace;
    try {
      placeDetail = await this.fetchAndValidatePlaceDetail(
        dto.googlePlaceId,
        languageCode,
      );
    } catch (error) {
      // createRestaurant と同じマッピング（Place 詳細が取れない = 404）
      this.logger.error('GooglePlaceDetailsFailed', 'createRestaurantDraft', {
        googlePlaceId: dto.googlePlaceId,
        error: (error as Error).message,
      });
      throw new NotFoundException('Google Place not found or invalid');
    }

    const addressComponents = placeDetail.addressComponents ?? [];
    // #1671 国とサブ領域は同じ addressComponents から同時に決まる。呼び分けない
    const { countryCode, subterritoryCode } =
      this.locationsService.extractLocationCodes(
        addressComponents as Parameters<
          LocationsService['extractLocationCodes']
        >[0],
      );

    const payload: RestaurantDraftTokenPayload = {
      googlePlaceId: dto.googlePlaceId,
      name: placeDetail.displayName!.text!,
      nameLanguageCode: languageCode,
      latitude: placeDetail.location!.latitude!,
      longitude: placeDetail.location!.longitude!,
      addressComponentsJson: JSON.stringify(addressComponents),
      plusCodeJson: placeDetail.plusCode
        ? JSON.stringify(placeDetail.plusCode)
        : null,
      address: buildDisplayAddress(addressComponents, countryCode),
      countryCode,
      subterritoryCode,
    };

    this.logger.debug('RestaurantDraftIssued', 'createRestaurantDraft', {
      googlePlaceId: dto.googlePlaceId,
      countryCode,
      subterritoryCode,
    });

    return {
      draft: {
        googlePlaceId: payload.googlePlaceId,
        name: payload.name,
        nameLanguageCode: payload.nameLanguageCode,
        latitude: payload.latitude,
        longitude: payload.longitude,
        addressComponents,
        address: payload.address,
        countryCode,
        // 表示専用。保存するのは countryCode のままなので、トークンには封じない
        countryName: extractCountryName(addressComponents),
      },
      draftToken: signRestaurantDraftToken(
        payload,
        env.SUPABASE_JWT_SECRET,
        Date.now(),
      ),
    };
  }

  /**
   * #1671 `draftToken` を検証し、**保存に使う値**と**書き換えられた項目**を返す。
   *
   * トークンが無ければ `null`（＝従来どおり Google の値をそのまま保存する経路）。
   * トークンが壊れている・期限切れ・別の店のものなら 400 で弾く。
   */
  private resolveConfirmedValues(dto: CreateRestaurantDto): {
    baseline: RestaurantDraftTokenPayload;
    confirmed: ConfirmedRestaurantValues;
    changedFields: string[];
  } | null {
    if (!dto.draftToken) return null;

    const baseline = verifyRestaurantDraftToken(
      dto.draftToken,
      env.SUPABASE_JWT_SECRET,
      Date.now(),
    );
    if (!baseline) {
      throw new BadRequestException(
        'draftToken is invalid or expired. Re-open the confirmation page.',
      );
    }

    // ⚠️ 別の店のトークンを付け替えて «確認済み» を騙れないようにする。
    //    ここが無いと、A 店の下読みで得たトークンで B 店を好きな値で作れる。
    if (baseline.googlePlaceId !== dto.googlePlaceId) {
      throw new BadRequestException(
        'draftToken was issued for a different googlePlaceId.',
      );
    }

    const confirmed: ConfirmedRestaurantValues = {
      name: dto.name ?? baseline.name,
      latitude: dto.latitude ?? baseline.latitude,
      longitude: dto.longitude ?? baseline.longitude,
      address: dto.address ?? baseline.address,
      countryCode: dto.countryCode ?? baseline.countryCode,
      // #1671 ⚠️ ユーザーは編集できないので dto を見ない。トークンの値をそのまま通す
      subterritoryCode: baseline.subterritoryCode,
    };

    return {
      baseline,
      confirmed,
      changedFields: diffConfirmedRestaurantValues(baseline, confirmed),
    };
  }

  /* ------------------------------------------------------------------ */
  /* GET /v1/restaurants/search (nearby restaurant search)               */
  /* ------------------------------------------------------------------ */
  async searchRestaurants(
    dto: QueryRestaurantsDto,
    viewerId?: string,
  ): Promise<QueryRestaurantsResponse> {
    this.logger.debug('SearchRestaurants', 'searchRestaurants', {
      lat: dto.lat,
      lng: dto.lng,
      radius: dto.radius,
    });

    // 近隣レストラン + 入札状況を DB から取得
    const results = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.repo.searchNearbyRestaurants(tx, dto),
    );

    this.logger.debug('SearchRestaurantsResult', 'searchRestaurants', {
      count: results.length,
    });

    // #1780 画像を持たない店の代替サムネイルを 1 クエリでまとめて引いてから詰める
    const fallbacks = await this.fetchFallbackThumbnails(
      results.map((r) => r.restaurant),
      viewerId,
    );

    // レスポンス変換は assembler に統一
    return results.map((r) => ({
      restaurant: this.assembler.enrichRestaurantsWithImageUrls(
        r.restaurant,
        fallbacks.get(r.restaurant.id),
      ),
      meta: r.meta,
    }));
  }

  /* ------------------------------------------------------------------ */
  /* POST /v1/restaurants (Google Place ID creation)                     */
  /* ------------------------------------------------------------------ */
  async createRestaurant(
    dto: CreateRestaurantDto,
    viewerId?: string,
  ): Promise<CreateRestaurantResponse> {
    this.logger.debug('CreateRestaurant', 'createRestaurant', {
      dto,
    });

    // 1. 対象の Google Place ID の restaurant が存在するか確認
    const existingRestaurant = await this.findRestaurantByGooglePlaceId(
      dto.googlePlaceId,
    );

    if (existingRestaurant) {
      /*
       * #1671 【設計】**既存店でも «空いている住所・国コード» は埋める。**
       *
       * ⚠️ **«62 万行が空» は実測では成り立っていない**（2026-09-05）。
       *    dev では address 99.73% / country_code 100.00% が既に埋まっており、
       *    ここが効くのは 0.27% 程度である。当初の想定は次のとおりだった:
       *
       * パイプライン製の行は `address` / `country_code` が空のままで、
       * ユーザーが POI を押しても «既存店だからそのまま開く» のでこの穴は
       * **永久に埋まらなかった**（チケット本文の指摘そのもの）。
       *
       * 確認ページを通ってきた（= draftToken がある）ときだけ埋める。
       * ⚠️ 既に入っている値は上書きしない（→ `fillMissingAddress` のコメント）。
       */
      let restaurant = existingRestaurant;
      const confirmationForExisting = this.resolveConfirmedValues(dto);

      if (confirmationForExisting) {
        const filled = await this.prisma.withTransaction(
          (tx: Prisma.TransactionClient) =>
            this.repo.fillMissingAddress(tx, {
              restaurantId: existingRestaurant.id,
              address: confirmationForExisting.confirmed.address,
              countryCode: confirmationForExisting.confirmed.countryCode,
              subterritoryCode:
                confirmationForExisting.confirmed.subterritoryCode,
            }),
        );

        if (filled > 0) {
          this.logger.log('RestaurantAddressFilled', 'createRestaurant', {
            restaurantId: existingRestaurant.id,
            changedFields: confirmationForExisting.changedFields,
          });
          // 埋めた値を返す（呼び出し元が古い値をキャッシュしないため）
          restaurant =
            (await this.findRestaurantByGooglePlaceId(dto.googlePlaceId)) ??
            existingRestaurant;
        }
      }

      const meta = await this.fetchRestaurantMeta(restaurant.id);
      const fallbacks = await this.fetchFallbackThumbnails(
        [restaurant],
        viewerId,
      );

      return {
        restaurant: this.assembler.enrichRestaurantsWithImageUrls(
          restaurant,
          fallbacks.get(restaurant.id),
        ),
        meta,
      };
    }

    // 2. 新規作成フロー
    //
    // #1671 確認ページを通ってきた場合（draftToken あり）は、Google 由来の値も
    // 現地言語コードも**署名済みトークンの中に入っている**ので、
    // **Google を 1 回も叩かずに**そのまま登録できる。
    const confirmation = this.resolveConfirmedValues(dto);

    if (confirmation) {
      const { baseline, confirmed, changedFields } = confirmation;

      const restaurant = await this.createRestaurantRecord({
        googlePlaceId: dto.googlePlaceId,
        languageCode: baseline.nameLanguageCode,
        // トークンへ封じた Google 由来の値を、Place 詳細の代わりに使う
        placeDetail: {
          displayName: { text: baseline.name },
          location: {
            latitude: baseline.latitude,
            longitude: baseline.longitude,
          },
          addressComponents: JSON.parse(
            baseline.addressComponentsJson,
          ) as google.maps.places.v1.IPlace['addressComponents'],
          plusCode: baseline.plusCodeJson
            ? (JSON.parse(
                baseline.plusCodeJson,
              ) as google.maps.places.v1.IPlace['plusCode'])
            : undefined,
        },
        confirmed,
      });

      // ⚠️ **書き換えを «記録する» ところまでがこのチケットの要件**である。
      //    どう扱うか（追認する / 荒らしとして扱う）は #1827 で決めるので、
      //    ここでは判断せず、後から数えられる形で残すだけにする。
      this.logger.log('RestaurantCreatedFromConfirmation', 'createRestaurant', {
        restaurantId: restaurant.id,
        googlePlaceId: restaurant.google_place_id,
        changedFields,
        userEditedDefaults: changedFields.length > 0,
      });

      const meta = await this.fetchRestaurantMeta(restaurant.id);
      const fallbacks = await this.fetchFallbackThumbnails(
        [restaurant],
        viewerId,
      );
      return {
        restaurant: this.assembler.enrichRestaurantsWithImageUrls(
          restaurant,
          fallbacks.get(restaurant.id),
        ),
        meta,
      };
    }

    // 2-1. 対象の Google Place ID の restaurant の現地の言語コードを特定
    const { languageCode: restaurantLanguageCode, placeDetailForLocalLang } =
      await this.resolveRestaurantLanguage(dto.googlePlaceId);

    // 2-2. types による飲食店判定
    this.ensureIsFoodAndDrink(placeDetailForLocalLang, dto.googlePlaceId);

    // 2-3. Place 詳細を取得して DB 登録まで実行
    let restaurant: PrismaRestaurants;

    try {
      const placeDetail = await this.fetchAndValidatePlaceDetail(
        dto.googlePlaceId,
        restaurantLanguageCode,
      );

      restaurant = await this.createRestaurantRecord({
        googlePlaceId: dto.googlePlaceId,
        languageCode: restaurantLanguageCode,
        placeDetail,
      });

      this.logger.debug('RestaurantCreated', 'createRestaurant', {
        restaurantId: restaurant.id,
        name: restaurant.name,
        googlePlaceId: restaurant.google_place_id,
      });
    } catch (error) {
      // 既存実装と同様、Place 詳細取得〜登録処理でのエラーは 404 にマッピング
      this.logger.error('GooglePlaceDetailsFailed', 'createRestaurant', {
        googlePlaceId: dto.googlePlaceId,
        error: (error as Error).message,
      });
      throw new NotFoundException('Google Place not found or invalid');
    }

    // 新規作成直後はレビュー/入札は 0 のことが多いが、
    // 既存実装との相性を保ちつつ meta は常に fetch する
    const meta = await this.fetchRestaurantMeta(restaurant.id);

    /*
    #1780 作ったばかりの店には dish_media がまだ 1 件も無いので、ここは必ず空振りする。
    それでも呼ぶのは、**既存店が createRestaurant を通り抜けてくる**（同じ place_id で
    2 回目以降）ときに «画像がある店だけ画像が出ない» のを作らないため。
    */
    const fallbacks = await this.fetchFallbackThumbnails(
      [restaurant],
      viewerId,
    );

    return {
      restaurant: this.assembler.enrichRestaurantsWithImageUrls(
        restaurant,
        fallbacks.get(restaurant.id),
      ),
      meta,
    };
  }

  /* ------------------------------------------------------------------ */
  /* GET /v1/restaurants/{id}/dish-media (restaurant dish media list)    */
  /* ------------------------------------------------------------------ */
  async getRestaurantDishMedia(
    restaurantId: string,
    dto: QueryRestaurantDishMediaDto,
    userId: string,
  ): Promise<QueryRestaurantDishMediaResponse> {
    this.logger.debug('GetRestaurantDishMedia', 'getRestaurantDishMedia', {
      restaurantId,
      cursor: dto.cursor,
      viewer: userId, // ログイン必須 API のため、冗長な 'anon' フォールバックは削除
    });

    // 対象レストランが存在するか検証
    const restaurantExists = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.repo.restaurantExists(tx, restaurantId),
    );
    if (!restaurantExists) {
      throw new NotFoundException('Restaurant not found');
    }

    // レストランに紐づく dish media をページング取得
    const dishMediaByRestaurant = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.dishMediaRepository.findDishMediaByRestaurant(
          tx,
          restaurantId,
          dto,
          userId,
        ),
    );

    const dishMediaIds = dishMediaByRestaurant.items.map(
      (l) => l.dish_media_id,
    );

    const dishMediaEntryItemsResult =
      await this.dishMediaService.fetchDishMediaEntryItems(dishMediaIds, {
        userId,
      });

    this.logger.debug(
      'GetRestaurantDishMediaResult',
      'getRestaurantDishMedia',
      {
        count: dishMediaEntryItemsResult.items.length,
      },
    );

    // 戻り値の型は Promise<QueryRestaurantDishMediaResponse> に統一
    return {
      data: dishMediaEntryItemsResult.items,
      nextCursor: dishMediaByRestaurant.nextCursor,
    };
  }

  /* ------------------------------------------------------------------ */
  /* GET /v1/restaurants/:id/opening-hours                               */
  /* ------------------------------------------------------------------ */
  /**
   * #1666 店舗詳細に出す «通常の 1 週間の営業時間»。
   *
   * ⚠️ **«いま開いているか» は返さない。** 判定は JST 固定で、店ごとのタイムゾーンを
   * 解決する仕組みがまだ無い（`shared/utils/openingHours.ts` の注記）。dev には韓国に
   * ある店が居るので、JST で «営業中» と書くとその店では嘘になる。時刻そのものは
   * 店の現地時刻なので出してよい。
   *
   * ⚠️ **店が存在しなくても 404 にしない。** 呼び出し側（店舗詳細）は既に店を持っている。
   * 「営業時間を知らない」と「店が無い」を別の失敗として扱わせる理由が無く、
   * どちらでも画面は «欄を出さない» になる。
   */
  async getRestaurantOpeningHours(
    restaurantId: string,
  ): Promise<GetRestaurantOpeningHoursResponse> {
    const from = new Date(`${jstDate(new Date())}T00:00:00Z`);
    const to = new Date(from.getTime() + EXCEPTION_DAYS * 86_400_000);
    const [rows, exceptionRows] = await this.prisma.withTransaction(
      async (tx: Prisma.TransactionClient) => [
        await this.repo.findRestaurantOpeningHours(tx, restaurantId),
        await this.repo.findUpcomingHoursExceptions(tx, restaurantId, from, to),
      ],
    );

    this.logger.debug(
      'GetRestaurantOpeningHours',
      'getRestaurantOpeningHours',
      {
        restaurantId,
        rowCount: rows.length,
      },
    );

    const exceptions = buildHoursExceptionDays(
      exceptionRows.map((row) => ({
        source: row.source,
        exceptionDate: row.exception_date.toISOString().slice(0, 10),
        isClosed: row.is_closed,
        opensAtMinutes: row.opens_at && timeColumnToMinutes(row.opens_at),
        closesAtMinutes: row.closes_at && timeColumnToMinutes(row.closes_at),
      })),
    ).map(({ date, spans }) => ({ date, spans: spans.map(toSpan) }));
    if (rows.length === 0) {
      return { days: [], exceptions, sources: [], fetchedAt: null };
    }

    const hourRows: RestaurantOpeningHourRow[] = rows.map((row) => ({
      source: row.source,
      dayOfWeek: row.day_of_week,
      opensAtMinutes: timeColumnToMinutes(row.opens_at),
      closesAtMinutes: timeColumnToMinutes(row.closes_at),
      crossesMidnight: row.crosses_midnight,
    }));

    const days = buildWeeklyOpeningHours(hourRows).map((day) => ({
      dayOfWeek: day.dayOfWeek,
      spans: day.spans.map(toSpan),
    }));

    // #2194 採らなかった出所の取得日を混ぜない（店の入力を出しながら、昨日の巡回日を添えることになる）
    const sources = usedHoursSources(hourRows);
    const fetchedAt = rows
      .filter((row) => sources.includes(row.source))
      .map((row) => row.fetched_at)
      .reduce<Date | null>(
        (latest, current) =>
          latest === null || current > latest ? current : latest,
        null,
      );

    return {
      days,
      exceptions,
      sources,
      fetchedAt: fetchedAt?.toISOString() ?? null,
    };
  }

  /* ------------------------------------------------------------------ */
  /* GET /v1/restaurants/:id/profile                                     */
  /* ------------------------------------------------------------------ */
  /**
   * #2194 店詳細に出す «店の連絡先と場所»。**自前の表だけを読む。Google は呼ばない**
   * （店を開くたびに課金と日次の枠を使う形にしない）。
   */
  async getRestaurantProfile(
    restaurantId: string,
  ): Promise<GetRestaurantProfileResponse> {
    const source = await this.prisma.withTransaction(
      async (tx: Prisma.TransactionClient) => {
        const found = await this.repo.findRestaurantProfileSource(
          tx,
          restaurantId,
        );
        if (!found) return null;
        return {
          ...found,
          isManagedByStore: await isManagedByStore(tx, restaurantId),
        };
      },
    );
    if (!source) throw new NotFoundException('Restaurant not found');

    return buildRestaurantProfile(source);
  }

  /**
   * #2194 店ページの «1 枚の絵» に使う画像のパス（GCS のオブジェクト。署名はしない）。
   *
   * アプリの店詳細と同じく、みんなの投稿 → 店の画像 の順。投稿の絵が選ばれたかどうかも
   * 返す（検索結果へ出すかの判断に使う。`api/src/share/restaurant-page.html.ts`）。
   */
  async getRestaurantCoverImage(
    restaurantId: string,
  ): Promise<{ path: string; isFromPost: boolean } | null> {
    return this.prisma.withTransaction(async (tx: Prisma.TransactionClient) => {
      const posts =
        await this.dishMediaRepository.findFallbackThumbnailsByRestaurantIds(
          tx,
          [restaurantId],
          undefined, // 共有と検索結果のためのページで、見る人を区別しない
        );
      const post = posts.get(restaurantId);
      if (post) return { path: post.thumbnail_path, isFromPost: true };

      const restaurant = await this.repo.findRestaurantById(tx, restaurantId);
      return restaurant?.image_path
        ? { path: restaurant.image_path, isFromPost: false }
        : null;
    });
  }

  /** #2194 店ページのサイトマップに載せる店（投稿がある店だけ・新しい順） */
  async listRestaurantsForSitemap(
    limit: number,
  ): Promise<{ id: string; lastPostedAt: Date }[]> {
    const rows = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.repo.findRestaurantsWithPosts(tx, limit),
    );
    return rows.map((row) => ({
      id: row.id,
      lastPostedAt: row.last_posted_at,
    }));
  }

  /* ------------------------------------------------------------------ */
  /* GET /v1/restaurants/:id (restaurant by ID)                          */
  /* ------------------------------------------------------------------ */
  async getRestaurantById(
    restaurantId: string,
    viewerId?: string,
  ): Promise<GetRestaurantByIdResponse> {
    this.logger.debug('GetRestaurantById', 'getRestaurantById', {
      restaurantId,
    });

    // #644 【設計】restaurant.id でレストラン情報を取得
    const restaurant = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.repo.findRestaurantById(tx, restaurantId),
    );

    if (!restaurant) {
      this.logger.debug('RestaurantNotFound', 'getRestaurantById', {
        restaurantId,
      });
      throw new NotFoundException('Restaurant not found');
    }

    // レビュー統計情報を取得
    const reviewStats = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.repo.getRestaurantReviewStats(tx, restaurant.id),
    );

    // 入札統計情報を取得
    const bidStats = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.repo.getRestaurantBidStats(tx, restaurant.id),
    );

    this.logger.debug('RestaurantFound', 'getRestaurantById', {
      restaurantId: restaurant.id,
      name: restaurant.name,
      reviewCount: reviewStats.reviewCount,
      averageRating: reviewStats.averageRating,
    });

    const fallbacks = await this.fetchFallbackThumbnails(
      [restaurant],
      viewerId,
    );

    return {
      restaurant: this.assembler.enrichRestaurantsWithImageUrls(
        restaurant,
        fallbacks.get(restaurant.id),
      ),
      meta: {
        reviewCount: reviewStats.reviewCount,
        averageRating: reviewStats.averageRating,
        totalCents: bidStats.totalCents,
        maxEndDate: bidStats.maxEndDate
          ? bidStats.maxEndDate.toISOString()
          : null,
      },
    };
  }

  /* ------------------------------------------------------------------ */
  /* GET /v1/restaurants/by-google-place-id (Google Place ID query)      */
  /* ------------------------------------------------------------------ */
  async getRestaurantByGooglePlaceId(
    dto: QueryRestaurantsByGooglePlaceIdDto,
    viewerId?: string,
  ): Promise<QueryRestaurantsByGooglePlaceIdResponse | null> {
    this.logger.debug(
      'GetRestaurantByGooglePlaceId',
      'getRestaurantByGooglePlaceId',
      {
        googlePlaceId: dto.googlePlaceId,
      },
    );

    // DB からレストランを検索
    const restaurant = await this.prisma.withTransaction(
      (tx: Prisma.TransactionClient) =>
        this.repo.findRestaurantByGooglePlaceId(tx, dto.googlePlaceId),
    );

    if (!restaurant) {
      this.logger.debug('RestaurantNotFound', 'getRestaurantByGooglePlaceId', {
        googlePlaceId: dto.googlePlaceId,
      });
      return null;
    }

    this.logger.debug('RestaurantFound', 'getRestaurantByGooglePlaceId', {
      restaurantId: restaurant.id,
      name: restaurant.name,
    });

    // ここも assembler に統一
    const fallbacks = await this.fetchFallbackThumbnails(
      [restaurant],
      viewerId,
    );
    return this.assembler.enrichRestaurantsWithImageUrls(
      restaurant,
      fallbacks.get(restaurant.id),
    );
  }
}
