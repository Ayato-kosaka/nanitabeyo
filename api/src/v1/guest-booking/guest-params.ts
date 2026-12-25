import { Param } from '@nestjs/common';
import { guestStoreKeySchema } from '@shared/contracts/guestBooking';
import { type GuestLinkKind, linkKindOf } from '@shared/domain/guestLink';
import { notFound } from '../../core/business';

export const isStoreKey = (value: string) =>
  guestStoreKeySchema.safeParse(value).success;

/** `:key`。形の違うものは «そういう店は無い» と返す */
export const StoreKey = () =>
  Param('key', {
    transform: (value: string) => {
      if (isStoreKey(value)) return value;
      throw notFound('STORE_NOT_FOUND');
    },
  });

/** `:token`。形の違う鍵で DB を引かない。種類（予約・待ち）の取り違えもここで止まる */
const token = (kind: GuestLinkKind) =>
  Param('token', {
    transform: (value: string) => {
      if (linkKindOf(value) === kind) return value;
      throw notFound('RESERVATION_NOT_FOUND');
    },
  });
export const ManageToken = () => token('m');
export const WaitToken = () => token('w');
