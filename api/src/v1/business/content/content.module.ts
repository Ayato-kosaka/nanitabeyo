import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import { LedgerCoreModule } from '../../../core/ledger';
import { StorageModule } from '../../../core/storage/storage.module';
import { ContentReportsModule } from '../../content-reports/content-reports.module';
import { DishMediaImportsModule } from '../../dish-media-imports/dish-media-imports.module';
import { MenusModule } from '../menus/menus.module';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';
import { SocialAccountsService } from './social-accounts.service';
import { StorePagesController } from './store-pages.controller';
import { StorePagesService } from './store-pages.service';
import { StoreReportsService } from './store-reports.service';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';
import { VoicesController } from './voices.controller';
import { VoicesService } from './voices.service';

/** #2197 動画・お知らせ・口コミと、店が自分で出したものを一般向けの店のページへ渡す口 */
@Module({
  imports: [
    BusinessCoreModule,
    LedgerCoreModule,
    MenusModule,
    StorageModule,
    DishMediaImportsModule,
    ContentReportsModule,
  ],
  controllers: [
    StorePagesController,
    VideosController,
    NewsController,
    VoicesController,
  ],
  providers: [
    StorePagesService,
    VideosService,
    SocialAccountsService,
    NewsService,
    VoicesService,
    StoreReportsService,
  ],
  exports: [StorePagesService, StoreReportsService, VideosService],
})
export class ContentModule {}
