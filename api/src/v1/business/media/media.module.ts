import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import { ImageIntake } from './image-intake';
import { PhotosController } from './photos.controller';
import { PhotosService } from './photos.service';
import { StoreImageFiles } from './store-image-files';
import { StoreMediaController } from './store-media.controller';

/** #2197 店の写真と、品・コース・お知らせに付ける画像 */
@Module({
  imports: [BusinessCoreModule],
  controllers: [PhotosController, StoreMediaController],
  providers: [PhotosService, ImageIntake, StoreImageFiles],
  exports: [ImageIntake],
})
export class MediaModule {}
