import type { BusinessPermission } from '@shared/domain/permissions';
import {
  apiError,
  type BusinessRequest,
  findMissingSecondFactor,
} from '../../../core/business';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

/** 会社の権限で守れない、本人の API で、強い操作の前に二段階認証を求める */
export function assertSecondFactorFor(
  login: Login,
  permission: BusinessPermission,
): void {
  const missing = findMissingSecondFactor(login.state, {
    permission,
    isRequiredForAll: false,
  });
  if (missing) throw apiError(missing, undefined, { permission });
}
