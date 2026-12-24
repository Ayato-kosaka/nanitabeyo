import { Module } from '@nestjs/common';
import { PostDisclosures } from './post-disclosures';

/** 投稿の API と共有ページが使う部分だけを分ける。AdsModule 全体を読むと、互いに読み込み合う */
@Module({ providers: [PostDisclosures], exports: [PostDisclosures] })
export class PostDisclosuresModule {}
