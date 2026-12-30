import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import { CloudTasksModule } from '../../../core/cloud-tasks/cloud-tasks.module';
import { env } from '../../../core/config/env';
import { LedgerCoreModule } from '../../../core/ledger';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { TranscoderModule } from '../../../core/transcoder/transcoder.module';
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
import { DishCategoryChoicesService } from './dish-category-choices.service';
import { MenuItemsService } from './menu-items.service';
import { MenuMediaService } from './menu-media.service';
import { MenuReader } from './menu-reader';
import { MenuSectionsService } from './menu-sections.service';
import { MenusController } from './menus.controller';

/** #2197 メニューとコース */
@Module({
  imports: [
    BusinessCoreModule,
    CloudTasksModule,
    LedgerCoreModule,
    MediaModule,
    // 料理の写真と動画は一般向けの投稿と同じ表に登録し、変換と料理の種類の検索も同じ処理を使う
    TranscoderModule,
    DishesModule,
    DishCategoryVariantsModule,
  ],
  controllers: [MenusController, CoursesController, MenuAssistantController],
  providers: [
    MenuItemsService,
    MenuSectionsService,
    MenuMediaService,
    MenuReader,
    DishCategoryChoicesService,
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
  exports: [MenuReader, MenuItemsService, MenuMediaService],
})
export class MenusModule {}
