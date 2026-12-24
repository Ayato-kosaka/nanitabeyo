import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import { MenusModule } from '../menus/menus.module';
import { StorePagesController } from './store-pages.controller';
import { StorePagesService } from './store-pages.service';

/** #2194 店が自分で出したものを、一般向けの店のページへ渡す */
@Module({
  imports: [BusinessCoreModule, MenusModule],
  controllers: [StorePagesController],
  providers: [StorePagesService],
  exports: [StorePagesService],
})
export class ContentModule {}
