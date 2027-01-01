// #2402 投稿（dish_media）とレビュー（dish_reviews）の読み取りで、ブロックの関係にある人の分を除くのを
// 忘れないための検査。論理削除の検査（soft-delete-read-boundary.spec.ts）と同じ方式で、ソースを調べる。
//
// ## 失敗したとき
// 一般の利用者に投稿・レビューを返す読み取りなら、user-blocks.ts の条件を、件数を切る前に加える。
// 除かないのが正しい場合だけ、場所・件数・理由を NOT_HIDDEN に書く。

import {
  listSourceFiles,
  readBraceBlock,
  readCallArguments,
  readCode,
  toRepoPath,
} from '../../../test/source-scan';

/** user-blocks.ts の条件。isShownTo は、コメントの条件（shown-comments.ts）の中で使う */
const CONDITION =
  /\b(exceptPostsBy|wherePostsExcept|whereReviewsExcept|isBlockedBetween)\(/;

/** 読み取りの 3 つの形。生の SQL・Prisma の呼び出し・ネストした指定 */
const READ =
  /(?:\b(?:FROM|JOIN)\s+|\bFROM\s[^;`()]*?,\s*)(dish_media|dish_reviews)\b|\b(dish_media|dish_reviews)\s*\.\s*(?:findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|count|aggregate|groupBy)\s*\(|\b(dish_media|dish_reviews)\s*:\s*(?:\{|true\b)/g;
/** ネストした指定を、書き込み（`data: { dish_media: { connect } }` など）と区別する目安 */
const NESTED_READ = /\b(where|select|orderBy|take|include|skip|cursor)\s*:/;
/** 関数・メソッドと、ファイルの直下の定数の宣言。読み取りの場所を、行番号ではなく名前で示す */
const DECLARATION =
  /^(?:export )?(?:async )?function (\w+)|^(?:export )?const (\w+)|^ {2}(?:(?:private|public|protected|static|async) )*(?!constructor|return|if|for|await)(\w+)(?:<[^\n>]*>)?\(/gm;

/** ブロックの条件を含まない読み取り。`場所:表` ごとの件数 */
function readsWithoutCondition(path: string, text: string): string[] {
  const declarations = [...text.matchAll(DECLARATION)].map((match) => ({
    at: match.index,
    name: match[1] ?? match[2] ?? match[3],
  }));
  const reads = [...text.matchAll(READ)].filter(
    (match) =>
      !match[3] ||
      match[0].endsWith('true') ||
      NESTED_READ.test(readBraceBlock(text, text.indexOf('{', match.index))),
  );
  return reads.flatMap((match, index) => {
    const at = match.index;
    const end = at + match[0].length - 1;
    const next = Math.min(
      reads[index + 1]?.index ?? text.length,
      declarations.find((one) => one.at > at)?.at ?? text.length,
    );
    const scope = match[1]
      ? text.slice(at, next)
      : match[2]
        ? readCallArguments(text, end)
        : // `include: { dish_media: true }` には、条件を書く場所が無い
          match[0].endsWith('true')
          ? ''
          : readBraceBlock(text, end);
    if (CONDITION.test(scope)) return [];
    const name = declarations.filter((one) => one.at <= at).at(-1)?.name;
    return [`${path}#${name ?? ''}:${match[1] ?? match[2] ?? match[3]}`];
  });
}

const SAME_FOR_EVERYONE =
  '評価の平均・件数・価格帯。全員に同じ値を返すため、除かない';
const OWN_RECORD = '自分の記録・自分の投稿。自分のものは、常に表示する';
const ONLY_RESTAURANTS =
  '店舗の並び順に使う集計。投稿そのものは返さず、店舗は投稿が無くても表示する';
const WRITE = '登録・編集・削除の処理';

/** 店舗・運営の画面と、利用者に応答しない処理。利用者どうしのブロックで、管理する内容を変えない */
const NOT_FOR_GUESTS = [
  'src/internal/resize-image/',
  'src/internal/transcoder/',
  'src/ops/',
  'src/tools/',
  'src/v1/admin/',
  'src/v1/business/ads/',
  'src/v1/business/analytics/',
  'src/v1/business/menus/',
  'src/v1/business/stores/',
  'src/v1/business/content/item-posts.service.ts',
  'src/v1/business/content/store-posts.ts',
  'src/v1/business/content/videos.service.ts',
  'src/v1/business/content/voices.service.ts',
];

/** 除かないのが正しい読み取り。`場所:表` ごとの、件数と理由 */
const NOT_HIDDEN: Readonly<Record<string, readonly [number, string]>> = {
  'src/internal/notifications/notification-job.service.ts#resolveRecipient:dish_media':
    [1, '知らせる相手を求める。相手とのブロックは、直後に確かめる'],
  'src/internal/notifications/notification-job.service.ts#resolveRecipient:dish_reviews':
    [1, '同上'],
  'src/v1/business/content/store-dishes.service.ts#findThumbnails:dish_media': [
    1,
    'findMedia で除いた後の投稿の、サムネイルだけを読む',
  ],
  'src/v1/business/content/store-dishes.service.ts#findRatings:dish_reviews': [
    1,
    SAME_FOR_EVERYONE,
  ],
  'src/v1/business/content/store-pages.service.ts#videos:dish_media': [
    1,
    '店舗が追加した SNS の投稿だけを読む。投稿者の利用者が居ない（dish_media の CHECK 制約）',
  ],
  'src/v1/content-reports/content-reports.repository.ts#existsTarget:dish_media':
    [1, '通報の対象の確認。ブロックした後も通報できる'],
  'src/v1/content-reports/content-reports.repository.ts#existsTarget:dish_reviews':
    [1, '同上'],
  'src/v1/dish-media/dish-media.repository.ts#findDishMediaIds:dish_reviews': [
    1,
    SAME_FOR_EVERYONE,
  ],
  'src/v1/dish-media/dish-media.repository.ts#findDishMediaByRestaurant:dish_media':
    [1, '続きの位置を、前のページの最後の投稿から求める。投稿は返さない'],
  'src/v1/dish-media/dish-media.repository.ts#findDishReviewsByUser:dish_reviews':
    [1, '1 人のレビュー。その人とのブロックは、呼び出し元が先に確かめる'],
  'src/v1/dish-media/dish-media.repository.ts#whereNotReactedToPostsBy:dish_media':
    [1, '除く投稿の ID を求める'],
  'src/v1/dish-media/dish-media.repository.ts#findDishMediaIdsPostedBy:dish_media':
    [1, '除く投稿の ID を求める'],
  'src/v1/dish-media/dish-media.repository.ts#getDishMediaEntriesByIds:dish_reviews':
    [2, `件数と平均（${SAME_FOR_EVERYONE}）と、自分が食べたか`],
  'src/v1/dish-media/dish-media.repository.ts#findPriceBandsByDishIds:dish_reviews':
    [1, SAME_FOR_EVERYONE],
  'src/v1/dish-media/dish-media.repository.ts#findDishMediaForMutation:dish_media':
    [1, WRITE],
  'src/v1/dish-media/dish-media.repository.ts#softDeleteDishMediaWithReviews:dish_reviews':
    [1, WRITE],
  'src/v1/dish-media/menu-item-links.ts#findMenuItemsOf:dish_media': [
    1,
    '渡された投稿に対応する、店舗の料理の名前だけを返す',
  ],
  'src/v1/dish-media/menu-item-links.ts#findLinkedItemIds:dish_media': [
    1,
    '同上（料理の ID）',
  ],
  'src/v1/dish-media/menu-item-links.ts#lockPost:dish_media': [2, WRITE],
  'src/v1/dish-media/store-media-writes.ts#stopStoreMedia:dish_media': [
    3,
    WRITE,
  ],
  'src/v1/dish-media/store-media-writes.ts#IS_COVER_OF_STOPPED_VIDEO:dish_media':
    [1, WRITE],
  'src/v1/dish-media/store-media-writes.ts#canSaveMedia:dish_media': [1, WRITE],
  'src/v1/dish-media/store-media-writes.ts#IS_USED_BY_GUESTS_DM:dish_reviews': [
    1,
    WRITE,
  ],
  'src/v1/dish-media/store-media-writes.ts#isBoundToOthersSql:dish_reviews': [
    1,
    WRITE,
  ],
  'src/v1/dish-media/store-media-writes.ts#waitForSaves:dish_media': [1, WRITE],
  'src/v1/dish-media/store-media-writes.ts#removeUnusedMedia:dish_media': [
    1,
    WRITE,
  ],
  'src/v1/dish-media/store-media-writes.ts#removeUnusedMedia:dish_reviews': [
    1,
    WRITE,
  ],
  'src/v1/dish-media/store-media-writes.ts#releaseAddedPosts:dish_media': [
    1,
    WRITE,
  ],
  'src/v1/dish-media/store-media-writes.ts#handOverAddedPosts:dish_media': [
    1,
    WRITE,
  ],
  'src/v1/dish-media/store-media.ts#findUnlistedStoreMediaIds:dish_media': [
    1,
    '店舗の素材の掲載の状態だけを読む',
  ],
  'src/v1/dish-media/store-media.ts#countPublishedMenuPhotos:dish_media': [
    1,
    '店舗の素材の枚数',
  ],
  'src/v1/dish-media-imports/dish-media-imports.service.ts#replicateExternalThumbnail:dish_media':
    [1, WRITE],
  'src/v1/dish-reviews/dish-reviews.repository.ts#reviewExists:dish_reviews': [
    1,
    WRITE,
  ],
  'src/v1/dish-reviews/dish-reviews.repository.ts#getReviewById:dish_reviews': [
    1,
    WRITE,
  ],
  'src/v1/dish-reviews/dish-reviews.repository.ts#findReviewForMutation:dish_reviews':
    [1, WRITE],
  'src/v1/dish-reviews/dish-reviews.repository.ts#getReviewRowById:dish_reviews':
    [1, WRITE],
  'src/v1/dishes/dishes.repository.ts#findReusableGoogleImportDishMediaByPlaceIdsAndCategory:dish_media':
    [2, '投稿者の居ない、取り込みの写真だけを読む'],
  'src/v1/dishes/dishes.repository.ts#isDishMediaCompleted:dish_media': [
    1,
    WRITE,
  ],
  'src/v1/guest-booking/guest-booking.service.ts#originOf:dish_media': [
    1,
    '予約の経路の記録。投稿は返さない',
  ],
  'src/v1/guest-booking/guest-courses.ts#selectedDish:dish_media': [
    1,
    '予約の画面で選択した料理の、種類の名前だけを読む',
  ],
  'src/v1/guest-notices/guest-notices.service.ts#sweepVisits:dish_reviews': [
    1,
    OWN_RECORD,
  ],
  'src/v1/notifications/notifications.repository.ts#findHiddenNotificationIds:dish_media':
    [1, '表示しない通知の ID を求める'],
  'src/v1/notifications/notifications.repository.ts#findHiddenNotificationIds:dish_reviews':
    [1, '同上'],
  'src/v1/restaurants/restaurants.repository.ts#searchNearbySavedRestaurants:dish_media':
    [1, ONLY_RESTAURANTS],
  'src/v1/restaurants/restaurants.repository.ts#searchNearbySavedRestaurants:dish_reviews':
    [2, SAME_FOR_EVERYONE],
  'src/v1/restaurants/restaurants.repository.ts#searchNearbyRestaurants:dish_media':
    [3, ONLY_RESTAURANTS],
  'src/v1/restaurants/restaurants.repository.ts#searchNearbyRestaurants:dish_reviews':
    [2, SAME_FOR_EVERYONE],
  'src/v1/restaurants/restaurants.repository.ts#getRestaurantReviewStats:dish_reviews':
    [1, SAME_FOR_EVERYONE],
  'src/v1/restaurants/restaurants.repository.ts#findRestaurantsWithPosts:dish_media':
    [1, '検索サイト向けの、店舗の一覧。見る人を区別しない'],
  'src/v1/review-comments/shown-comments.ts#IS_SHOWN_COMMENT:dish_reviews': [
    2,
    'コメントの表示の条件。ブロックは isShownTo が確かめる',
  ],
  'src/v1/share-links/share-links.resolvers.ts#findVisibleDishMedia:dish_media':
    [
      1,
      '共有リンクの見出しの画像。見る人を区別しない。開いた後の画面は GET /v1/dish-media が除く',
    ],
  'src/v1/users/my-dishes.query.ts#buildMyDishesCandidates:dish_media': [
    1,
    OWN_RECORD,
  ],
  'src/v1/users/my-dishes.query.ts#buildMyDishesCandidates:dish_reviews': [
    2,
    OWN_RECORD,
  ],
  'src/v1/users/my-dishes.query.ts#buildMyDishesPageQuery:dish_media': [
    2,
    `保存した日と、記録した写真の ID。${OWN_RECORD}。写真の内容は getDishMediaEntriesByIds が除く`,
  ],
  'src/v1/users/my-dishes.query.ts#buildMyDishesPageQuery:dish_reviews': [
    1,
    SAME_FOR_EVERYONE,
  ],
  'src/v1/users/my-dishes.query.ts#buildMyDishMapPinsQuery:dish_media': [
    1,
    `記録した写真の ID。${OWN_RECORD}。写真の内容は、同じ問い合わせの最後の結合で除く`,
  ],
  'src/v1/users/my-dishes.query.ts#buildMyDishesOldestWantSaveQuery:dish_media':
    [1, OWN_RECORD],
  'src/v1/users/my-dishes.query.ts#buildMyDishesOldestWantSaveQuery:dish_reviews':
    [1, OWN_RECORD],
  'src/v1/users/users.repository.ts#findMyDishesOldestOccurredAt:dish_reviews':
    [1, OWN_RECORD],
  'src/v1/users/users.repository.ts#findDishMediaPathsByUser:dish_media': [
    1,
    WRITE,
  ],
};

const countOf = (places: readonly string[]) =>
  places.reduce<Record<string, number>>((counts, place) => {
    counts[place] = (counts[place] ?? 0) + 1;
    return counts;
  }, {});

describe('#2402 投稿とレビューの読み取りは、ブロックの関係にある人の分を除く', () => {
  it('除いていない読み取りは、理由を書いた一覧と、場所も件数も一致する', () => {
    const found = listSourceFiles()
      .map((file) => ({ path: toRepoPath(file), text: readCode(file) }))
      .filter(
        ({ path }) => !NOT_FOR_GUESTS.some((prefix) => path.startsWith(prefix)),
      )
      .flatMap(({ path, text }) => readsWithoutCondition(path, text));
    expect(countOf(found)).toEqual(
      Object.fromEntries(
        Object.entries(NOT_HIDDEN).map(([place, [count]]) => [place, count]),
      ),
    );
  });

  it('対象外とした場所が実在する', () => {
    const paths = listSourceFiles().map(toRepoPath);
    expect(
      NOT_FOR_GUESTS.filter(
        (prefix) => !paths.some((path) => path.startsWith(prefix)),
      ),
    ).toEqual([]);
  });

  it('【自己検査】3 つの形の付け忘れを検出し、条件のあるものは検出しない', () => {
    const source = (isHidden: boolean) => `
export class Sample {
  async raw(ids: string[]) {
    return this.db.$queryRaw\`
      SELECT dm.id FROM dish_media dm WHERE dm.deleted_at IS NULL${isHidden ? '${exceptPostsBy(ids)}' : ''} LIMIT 5\`;
  }

  async call(ids: string[]) {
    return this.db.dish_reviews.findMany({ where: { deleted_at: null${isHidden ? ', ...whereReviewsExcept(ids)' : ''} } });
  }

  async nested(ids: string[]) {
    return this.db.dishes.findMany({
      include: { dish_reviews: { where: { deleted_at: null${isHidden ? ', ...whereReviewsExcept(ids)' : ''} } } },
    });
  }

  async write(id: string) {
    await this.db.payouts.create({ data: { dish_media: { connect: { id } } } });
  }
}`;
    expect(readsWithoutCondition('a.ts', source(false))).toEqual([
      'a.ts#raw:dish_media',
      'a.ts#call:dish_reviews',
      'a.ts#nested:dish_reviews',
    ]);
    expect(readsWithoutCondition('a.ts', source(true))).toEqual([]);
    expect(
      readsWithoutCondition(
        'b.ts',
        `
export class Sample {
  async comma() {
    return this.db.$queryRaw\`SELECT dm.id FROM dishes d, dish_media dm WHERE dm.dish_id = d.id\`;
  }

  async whole() {
    return this.db.dishes.findMany({ include: { dish_reviews: true } });
  }
}`,
      ),
    ).toEqual(['b.ts#comma:dish_media', 'b.ts#whole:dish_reviews']);
  });
});
