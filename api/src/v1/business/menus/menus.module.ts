import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import { CloudTasksModule } from '../../../core/cloud-tasks/cloud-tasks.module';
import { env } from '../../../core/config/env';
import { LedgerCoreModule } from '../../../core/ledger';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { DishCategoryVariantsModule } from '../../dish-category-variants/dish-category-variants.module';
import { DishesModule } from '../../dishes/dishes.module';
import { MediaModule } from '../media/media.module';
import { AssistantQuota } from './assistant/assistant-quota';
import { chooseAssistant } from './assistant/choose-assistant';
import { MenuAssistant } from './assistant/menu-assistant';
import { MenuAssistantController } from './assistant/menu-assistant.controller';
import { MenuReadingsService } from './assistant/menu-readings.service';
import { MenuTranslationsService } from './assistant/menu-translations.service';
import { CoursesController } from './courses.controller';
import { CoursesService } from './courses.service';
import { InternalMenusController } from './internal-menus.controller';
import { MenuItemsService } from './menu-items.service';
import { MenuPhotosService } from './menu-photos.service';
import { MenuPublisher } from './menu-publisher';
import { MenuReader } from './menu-reader';
import { MenusController } from './menus.controller';
import { MenusService } from './menus.service';

/** #2197 メニューとコース */
@Module({
  imports: [
    BusinessCoreModule,
    CloudTasksModule,
    LedgerCoreModule,
    MediaModule,
    // 品目の写真は一般向けの投稿と同じ表に入れ、料理カテゴリーも同じ検索から選ぶ
    DishesModule,
    DishCategoryVariantsModule,
  ],
  controllers: [
    MenusController,
    CoursesController,
    InternalMenusController,
    MenuAssistantController,
  ],
  providers: [
    MenusService,
    MenuItemsService,
    MenuPhotosService,
    MenuReader,
    MenuPublisher,
    CoursesService,
    AssistantQuota,
    MenuReadingsService,
    MenuTranslationsService,
    {
      provide: MenuAssistant,
      inject: [AppLoggerService],
      useFactory: (logger: AppLoggerService) => chooseAssistant(env, logger),
    },
  ],
  exports: [MenuReader, MenuPublisher, MenuItemsService],
})
export class MenusModule {}
