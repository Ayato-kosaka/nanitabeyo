import { Module } from '@nestjs/common';
import { AdminModule } from './admin/admin.module';
import { BusinessModule } from './business/business.module';
import { GuestBookingModule } from './guest-booking/guest-booking.module';
import { GuestNoticesModule } from './guest-notices/guest-notices.module';
import { HelloModule } from './hello/hello.module';
import { DishMediaModule } from './dish-media/dish-media.module';
import { DishMediaImportsModule } from './dish-media-imports/dish-media-imports.module';
import { DishCategoriesModule } from './dish-categories/dish-categories.module';
import { DishCategoryVariantsModule } from './dish-category-variants/dish-category-variants.module';
import { DishReviewsModule } from './dish-reviews/dish-reviews.module';
import { ReviewCommentsModule } from './review-comments/review-comments.module';
import { DishesModule } from './dishes/dishes.module';
import { LocationsModule } from './locations/locations.module';
import { UsersModule } from './users/users.module';
import { FeedbackModule } from './feedback/feedback.module';
import { RestaurantsModule } from './restaurants/restaurants.module';
import { UserUploadsModule } from './user-uploads/user-uploads.module';
import { NotificationsModule } from './notifications/notifications.module';
import { LogsModule } from './logs/logs.module';
import { ContributionTasksModule } from './contribution-tasks/contribution-tasks.module';
import { DishCategoryGroupVotesModule } from './dish-category-group-votes/dish-category-group-votes.module';
import { ShareLinksModule } from './share-links/share-links.module';
import { ContentReportsModule } from './content-reports/content-reports.module';
import { RestaurantReportsModule } from './restaurant-reports/restaurant-reports.module';
import { LpEventsModule } from './lp-events/lp-events.module';
import { MapsModule } from './maps/maps.module';
import { PartnerModule } from './partner/partner.module';

@Module({
  imports: [
    BusinessModule,
    AdminModule,
    GuestBookingModule,
    GuestNoticesModule,
    PartnerModule,
    HelloModule,
    MapsModule,
    DishMediaModule,
    DishMediaImportsModule,
    DishCategoriesModule,
    DishCategoryVariantsModule,
    DishReviewsModule,
    ReviewCommentsModule,
    DishesModule,
    LocationsModule,
    UsersModule,
    FeedbackModule,
    RestaurantsModule,
    UserUploadsModule,
    NotificationsModule,
    LogsModule,
    LpEventsModule,
    ContributionTasksModule,
    DishCategoryGroupVotesModule,
    ShareLinksModule,
    ContentReportsModule,
    RestaurantReportsModule,
  ],
})
export class V1Module {}
