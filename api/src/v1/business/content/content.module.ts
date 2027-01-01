import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import { LedgerCoreModule } from '../../../core/ledger';
import { RemoteConfigModule } from '../../../core/remote-config/remote-config.module';
import { StorageModule } from '../../../core/storage/storage.module';
import { ContentReportsModule } from '../../content-reports/content-reports.module';
import { DishMediaModule } from '../../dish-media/dish-media.module';
import { DishMediaImportsModule } from '../../dish-media-imports/dish-media-imports.module';
import { ReviewCommentsModule } from '../../review-comments/review-comments.module';
import { UserBlocksModule } from '../../user-blocks/user-blocks.module';
import { PostDisclosuresModule } from '../ads/post-disclosures.module';
import { MenusModule } from '../menus/menus.module';
import { ItemPostsController } from './item-posts.controller';
import { ItemPostsService } from './item-posts.service';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';
import { PublishedStores } from './published-stores';
import { SocialAccountsService } from './social-accounts.service';
import { StoreDishesController } from './store-dishes.controller';
import { StoreDishesService } from './store-dishes.service';
import { StorePagesController } from './store-pages.controller';
import { StorePagesService } from './store-pages.service';
import { ReportedChangesService } from './reported-changes.service';
import { StoreReportsService } from './store-reports.service';
import { StorePostJobsService } from './store-post-jobs.service';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';
import { VoicesController } from './voices.controller';
import { VoicesService } from './voices.service';

/** #2197 / #2246 動画・お知らせ・口コミの管理と、店舗の登録内容を一般向けの店舗詳細へ渡す API */
@Module({
  imports: [
    BusinessCoreModule,
    LedgerCoreModule,
    MenusModule,
    StorageModule,
    DishMediaModule,
    PostDisclosuresModule,
    DishMediaImportsModule,
    ContentReportsModule,
    RemoteConfigModule,
    ReviewCommentsModule,
    UserBlocksModule,
  ],
  controllers: [
    StorePagesController,
    StoreDishesController,
    ItemPostsController,
    VideosController,
    NewsController,
    VoicesController,
  ],
  providers: [
    PublishedStores,
    StorePagesService,
    StoreDishesService,
    ItemPostsService,
    VideosService,
    SocialAccountsService,
    NewsService,
    VoicesService,
    ReportedChangesService,
    StoreReportsService,
    StorePostJobsService,
  ],
  exports: [
    ReportedChangesService,
    StorePagesService,
    StoreReportsService,
    VideosService,
  ],
})
export class ContentModule {}
