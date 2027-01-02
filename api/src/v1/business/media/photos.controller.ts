import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { orderInput } from '@shared/contracts/menus';
import {
  type CreatedPhoto,
  coverInput,
  createPhotoQuery,
  type PhotoList,
  type StorePhoto,
  updatePhotoInput,
  type UploadedImage,
} from '@shared/contracts/storeMedia';
import type { Request } from 'express';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { ImageIntake } from './image-intake';
import { linkedRestaurant, PhotosService } from './photos.service';
import { toStoreImage } from './store-image-files';

@Controller('v1/business/stores/:storeId')
export class PhotosController {
  constructor(
    private readonly photos: PhotosService,
    private readonly intake: ImageIntake,
  ) {}

  /** コース・お知らせに登録する画像を保存する。保存した時点では、どこにも表示しない。料理の写真は `media/menu-photos` */
  @Post('media/images')
  @RequireBusinessPermission('menu:write')
  async uploadImage(
    @CurrentStore() store: StoreContext,
    @Req() request: Request,
  ): Promise<UploadedImage> {
    const { path, ...rest } = await this.intake.take(store.storeId, request);
    const image = toStoreImage(path);
    if (!image) throw new Error('STORE_IMAGE_PATH');
    return { image, ...rest };
  }

  @Get('photos')
  @RequireBusinessPermission('store_profile:write')
  list(@CurrentStore() store: StoreContext): Promise<PhotoList> {
    return this.photos.list(store);
  }

  @Post('photos')
  @RequireBusinessPermission('store_profile:write')
  async create(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodQuery(createPhotoQuery) input: z.output<typeof createPhotoQuery>,
    @Req() request: Request,
  ): Promise<CreatedPhoto> {
    // 置けない店の画像を、先に変換してしまわない
    linkedRestaurant(store);
    const taken = await this.intake.take(store.storeId, request);
    return this.photos.create(store, actor, input, taken);
  }

  @Put('photos/order')
  @HttpCode(204)
  @RequireBusinessPermission('store_profile:write')
  reorder(
    @CurrentStore() store: StoreContext,
    @ZodBody(orderInput) { ids }: z.output<typeof orderInput>,
  ): Promise<void> {
    return this.photos.reorder(store, ids);
  }

  @Put('photos/cover')
  @RequireBusinessPermission('store_profile:write')
  setCover(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(coverInput) input: z.output<typeof coverInput>,
  ): Promise<StorePhoto> {
    return this.photos.setCover(store, actor, input);
  }

  @Patch('photos/:photoId')
  @RequireBusinessPermission('store_profile:write')
  update(
    @CurrentStore() store: StoreContext,
    @IdParam('photoId') photoId: string,
    @ZodBody(updatePhotoInput) input: z.output<typeof updatePhotoInput>,
  ): Promise<StorePhoto> {
    return this.photos.update(store, photoId, input);
  }

  @Delete('photos/:photoId')
  @HttpCode(204)
  @RequireBusinessPermission('store_profile:write')
  remove(
    @CurrentStore() store: StoreContext,
    @IdParam('photoId') photoId: string,
  ): Promise<void> {
    return this.photos.remove(store, photoId);
  }
}
