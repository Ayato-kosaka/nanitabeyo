import { Injectable } from '@nestjs/common';
import {
  type createNewsInput,
  MAX_NEWS_ROWS,
  type NewsList,
  type NewsTranslations,
  type StoreNews,
  type updateNewsInput,
} from '@shared/contracts/storeNews';
import { withoutStaleDrafts } from '@shared/domain/menu';
import type { z } from 'zod';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { assertOwnImage } from '../media/image-intake';
import { linkedRestaurant, personOf } from '../media/photos.service';
import { toStoreImage } from '../media/store-image-files';

type Row = Prisma.restaurant_newsGetPayload<object>;
type Fields = Partial<
  Omit<z.output<typeof createNewsInput>, 'id' | 'translations'>
> & { translations?: NewsTranslations };

/** #2197 お知らせ。客に出すのは StorePagesService で、期間と公開はそちらが毎回確かめる */
@Injectable()
export class NewsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async list(store: StoreContext): Promise<NewsList> {
    const rows = await this.transaction.db.restaurant_news.findMany({
      where: { owner_store_id: store.storeId },
      orderBy: [{ starts_at: 'desc' }, { id: 'asc' }],
      take: MAX_NEWS_ROWS,
    });
    return {
      news: rows.map(toNews),
      canPublish: store.isVerified,
      isLinked: store.restaurantId !== null,
    };
  }

  async create(
    store: StoreContext,
    actor: ActorContext,
    { id, ...input }: z.output<typeof createNewsInput>,
  ): Promise<StoreNews> {
    const restaurantId = linkedRestaurant(store);
    assertOwnImage(store.storeId, input.imagePath ?? null);
    return this.transaction.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`news:${store.storeId}`}, 0))`;
      const count = await tx.restaurant_news.count({
        where: { owner_store_id: store.storeId, id: { not: id } },
      });
      if (count >= MAX_NEWS_ROWS)
        throw unprocessable('TOO_MANY_ROWS', 'too many news', {
          max: MAX_NEWS_ROWS,
        });
      const inserted = await tx.restaurant_news.createMany({
        data: {
          ...toColumns(input),
          id,
          restaurant_id: restaurantId,
          owner_store_id: store.storeId,
          title: input.title,
          ends_at: new Date(input.endsMs),
          created_by: personOf(actor),
        },
        skipDuplicates: true,
      });
      if (inserted.count > 0) await this.record(tx, store, 'news.created', id);
      return toNews(await this.find(tx, store.storeId, id));
    });
  }

  async update(
    store: StoreContext,
    newsId: string,
    { lockNo, ...input }: z.output<typeof updateNewsInput>,
  ): Promise<StoreNews> {
    assertOwnImage(store.storeId, input.imagePath ?? null);
    return this.transaction.run(async (tx) => {
      const before = await this.find(tx, store.storeId, newsId);
      const isRewritten =
        (input.title !== undefined && input.title !== before.title) ||
        (input.body !== undefined && input.body !== before.body);
      const { count } = await tx.restaurant_news.updateMany({
        where: { id: newsId, lock_no: lockNo },
        data: {
          ...toColumns({
            ...input,
            translations: isRewritten
              ? withoutStaleDrafts(
                  before.translations as NewsTranslations,
                  input.translations,
                )
              : input.translations,
          }),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
      });
      if (count === 0) throw conflict('EDITED_BY_OTHERS');
      if (
        input.isPublished !== undefined &&
        input.isPublished !== before.is_published
      )
        await this.record(
          tx,
          store,
          input.isPublished ? 'news.published' : 'news.unpublished',
          newsId,
        );
      return toNews(await this.find(tx, store.storeId, newsId));
    });
  }

  async remove(store: StoreContext, newsId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      await this.find(tx, store.storeId, newsId);
      await tx.restaurant_news.delete({ where: { id: newsId } });
      await this.record(tx, store, 'news.deleted', newsId);
    });
  }

  private async find(tx: Tx, storeId: string, id: string): Promise<Row> {
    const row = await tx.restaurant_news.findFirst({
      where: { id, owner_store_id: storeId },
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    targetId: string,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'news',
      targetId,
    });
}

/** 送られてきた項目だけの列。undefined は変更しない */
const toColumns = (input: Fields) => ({
  title: input.title,
  body: input.body,
  image_path: input.imagePath,
  translations: input.translations,
  shows_on_booking: input.showsOnBooking,
  starts_at:
    input.startsMs === undefined ? undefined : new Date(input.startsMs),
  ends_at: input.endsMs === undefined ? undefined : new Date(input.endsMs),
  is_published: input.isPublished,
});

const toNews = (row: Row): StoreNews => ({
  id: row.id,
  title: row.title,
  body: row.body,
  image: toStoreImage(row.image_path),
  translations: row.translations as NewsTranslations,
  showsOnBooking: row.shows_on_booking,
  startsMs: row.starts_at.getTime(),
  endsMs: row.ends_at.getTime(),
  isPublished: row.is_published,
  updatedMs: row.updated_at.getTime(),
  lockNo: row.lock_no,
});
