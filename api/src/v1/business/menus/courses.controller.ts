import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  type CourseList,
  courseOrderInput,
  createCourseInput,
  type StoreCourse,
  updateCourseInput,
} from '@shared/contracts/courses';
import type { z } from 'zod';
import {
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
} from '../../../core/business';
import { CoursesService } from './courses.service';

@Controller('v1/business/stores/:storeId/courses')
export class CoursesController {
  constructor(private readonly courses: CoursesService) {}

  @Get()
  @RequireBusinessPermission('menu:write')
  list(@CurrentStore() store: StoreContext): Promise<CourseList> {
    return this.courses.list(store);
  }

  @Post()
  @RequireBusinessPermission('menu:write')
  create(
    @CurrentStore() store: StoreContext,
    @ZodBody(createCourseInput) input: z.output<typeof createCourseInput>,
  ): Promise<StoreCourse> {
    return this.courses.create(store, input);
  }

  @Put('order')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  reorder(
    @CurrentStore() store: StoreContext,
    @ZodBody(courseOrderInput) { ids }: z.output<typeof courseOrderInput>,
  ): Promise<void> {
    return this.courses.reorder(store, ids);
  }

  @Patch(':courseId')
  @RequireBusinessPermission('menu:write')
  update(
    @CurrentStore() store: StoreContext,
    @IdParam('courseId') courseId: string,
    @ZodBody(updateCourseInput) input: z.output<typeof updateCourseInput>,
  ): Promise<StoreCourse> {
    return this.courses.update(store, courseId, input);
  }

  @Post(':courseId/copy')
  @RequireBusinessPermission('menu:write')
  copy(
    @CurrentStore() store: StoreContext,
    @IdParam('courseId') courseId: string,
  ): Promise<StoreCourse> {
    return this.courses.copy(store, courseId);
  }

  @Delete(':courseId')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  remove(
    @CurrentStore() store: StoreContext,
    @IdParam('courseId') courseId: string,
  ): Promise<void> {
    return this.courses.remove(store, courseId);
  }
}
