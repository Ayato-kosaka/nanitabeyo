import { Injectable, type OnModuleInit } from '@nestjs/common';
import { BusinessTransaction } from '../../../core/business';
import { OutboxDispatcher, OutboxRegistry } from '../../../core/ledger';
import { DishMediaImportsService } from '../../dish-media-imports/dish-media-imports.service';
import { lockActiveStore, lockStores } from '../stores/store-lock';
import {
  enqueuePostDetails,
  POST_DETAILS_TOPIC,
  POST_DRAFTS_TOPIC,
  type PostDetailsJob,
  type PostDraftsJob,
} from './store-post-jobs';
import { publishDraftPosts } from './store-posts';

/** 1 回に読む投稿の件数。残りは次の回に読み、予約の確認などのほかの送信を待たせない */
const POSTS_PER_JOB = 5;

/** #2377 店舗の SNS の投稿について、変更の確定の後に行う処理（store-post-jobs.ts）を行う */
@Injectable()
export class StorePostJobsService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly outbox: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
    private readonly importer: DishMediaImportsService,
  ) {}

  onModuleInit(): void {
    this.outbox.handle(POST_DETAILS_TOPIC, ({ storeId, payload }) =>
      this.readDetails(storeId, (payload as PostDetailsJob).dishMediaIds),
    );
    this.outbox.handle(POST_DRAFTS_TOPIC, ({ storeId, payload }) =>
      this.publishDrafts(storeId, (payload as PostDraftsJob).personId),
    );
  }

  /**
   * 投稿先から読む。店舗が投稿を追加するときと同じ処理を使い、読めなかった場合も同じく、投稿はそのまま残す。
   * 同じ投稿を 2 回処理しても、サムネイルを保存した後の回は何もしない
   */
  private async readDetails(
    storeId: string,
    dishMediaIds: readonly string[],
  ): Promise<void> {
    const results = await Promise.allSettled(
      dishMediaIds.slice(0, POSTS_PER_JOB).map((id) => this.readPost(id)),
    );
    const rest = dishMediaIds.slice(POSTS_PER_JOB);
    if (rest.length > 0) {
      await this.transaction.run((tx) => enqueuePostDetails(tx, storeId, rest));
      this.dispatcher.kick();
    }
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  }

  private async readPost(dishMediaId: string): Promise<void> {
    const post =
      await this.transaction.db.dish_media_external_embeddings.findFirst({
        where: {
          dish_media_id: dishMediaId,
          dish_media: { is: { deleted_at: null, thumbnail_path: '' } },
        },
        select: { canonical_url: true },
      });
    if (!post) return;
    const read = await this.importer.read(post.canonical_url);
    await this.transaction.run((tx) =>
      this.importer.writeDetails(tx, dishMediaId, read),
    );
    await this.importer.copyThumbnail(dishMediaId, read);
  }

  private async publishDrafts(
    storeId: string,
    personId: string,
  ): Promise<void> {
    const hasRegistered = await this.transaction.run(async (tx) => {
      await lockStores(tx, [storeId]);
      const { status } = await tx.stores.findUniqueOrThrow({
        where: { id: storeId },
        select: { status: true },
      });
      // 解約の間は登録しない。再開のときに登録する
      if (status === 'closed') return false;
      const store = await lockActiveStore(tx, storeId);
      return publishDraftPosts(tx, store, personId);
    });
    if (hasRegistered) this.dispatcher.kick();
  }
}
