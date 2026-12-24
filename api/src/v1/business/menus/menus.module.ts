import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import { LedgerCoreModule } from '../../../core/ledger';
import { CoursesController } from './courses.controller';
import { CoursesService } from './courses.service';
import { InternalMenusController } from './internal-menus.controller';
import { MenuItemsService } from './menu-items.service';
import { MenuPublisher } from './menu-publisher';
import { MenuReader } from './menu-reader';
import { MenusController } from './menus.controller';
import { MenusService } from './menus.service';

/** #2197 メニューとコース */
@Module({
  imports: [BusinessCoreModule, LedgerCoreModule],
  controllers: [MenusController, CoursesController, InternalMenusController],
  providers: [
    MenusService,
    MenuItemsService,
    MenuReader,
    MenuPublisher,
    CoursesService,
  ],
  exports: [MenuReader, MenuPublisher],
})
export class MenusModule {}
