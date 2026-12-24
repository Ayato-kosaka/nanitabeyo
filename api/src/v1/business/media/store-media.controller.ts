import { Controller, Get, NotFoundException, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { StoreImageFiles } from './store-image-files';

/** 手元で動かしているときだけ、フォルダに置いた画像を返す。本番の画像は CDN が返し、ここは必ず 404 */
@Controller('v1/store-media')
export class StoreMediaController {
  constructor(private readonly files: StoreImageFiles) {}

  @Get('*path')
  read(@Req() request: Request, @Res() response: Response): void {
    const path = request.path.replace(/^\/v1\/store-media\//, '');
    const file = this.files.localFile(path);
    if (!file) throw new NotFoundException();
    response.type('image/webp').sendFile(file);
  }
}
