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
  accountStoresInput,
  type FeeActionInput,
  feeActionInput,
  mockAccountInput,
  type OnboardingLink,
  type PaymentAccount,
  type PaymentList,
  paymentListInput,
  payoutScheduleInput,
  type PolicyInput,
  policyInput,
  type PolicyList,
  policyOrderInput,
  type PolicyVersionInput,
  policyVersionInput,
  type RefundInput,
  refundInput,
  type ReservationPaymentDetail,
} from '@shared/contracts/payments';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentOrganization,
  CurrentStore,
  IdParam,
  type OrganizationContext,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { PaymentAccounts } from './payment-accounts';
import { PaymentPolicies } from './payment-policies';
import { ReservationPayments } from './reservation-payments.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

/** #2197 店の «カードの決まり» */
@Controller('v1/business/stores/:storeId/payment-policies')
export class PaymentPoliciesController {
  constructor(private readonly policies: PaymentPolicies) {}

  @Get()
  @RequireBusinessPermission('guest_payment:read')
  list(@CurrentStore() store: StoreContext): Promise<PolicyList> {
    return this.policies.list(store.storeId);
  }

  @Post()
  @RequireBusinessPermission('payment_policy:write')
  create(
    @CurrentStore() store: StoreContext,
    @ZodBody(policyInput) input: PolicyInput,
  ): Promise<PolicyList> {
    return this.policies.create(store, input);
  }

  @Put('order')
  @RequireBusinessPermission('payment_policy:write')
  reorder(
    @CurrentStore() store: StoreContext,
    @ZodBody(policyOrderInput) input: z.output<typeof policyOrderInput>,
  ): Promise<PolicyList> {
    return this.policies.reorder(store, input.policyKeys);
  }

  @Post(':policyKey/versions')
  @RequireBusinessPermission('payment_policy:write')
  addVersion(
    @CurrentStore() store: StoreContext,
    @IdParam('policyKey') policyKey: string,
    @ZodBody(policyVersionInput) input: PolicyVersionInput,
  ): Promise<PolicyList> {
    return this.policies.addVersion(store, policyKey, input);
  }

  @Delete(':policyKey')
  @RequireBusinessPermission('payment_policy:write')
  stop(
    @CurrentStore() store: StoreContext,
    @IdParam('policyKey') policyKey: string,
  ): Promise<PolicyList> {
    return this.policies.stop(store, policyKey);
  }
}

/** #2197 予約のお金（請求・免除・返金） */
@Controller('v1/business/stores/:storeId')
export class ReservationPaymentsController {
  constructor(private readonly payments: ReservationPayments) {}

  @Get('reservation-payments')
  @RequireBusinessPermission('guest_payment:read')
  list(
    @CurrentStore() store: StoreContext,
    @ZodQuery(paymentListInput) input: z.output<typeof paymentListInput>,
  ): Promise<PaymentList> {
    return this.payments.list(store, input);
  }

  @Get('reservations/:reservationId/payment')
  @RequireBusinessPermission('guest_payment:read')
  detail(
    @CurrentStore() store: StoreContext,
    @IdParam('reservationId') reservationId: string,
  ): Promise<ReservationPaymentDetail> {
    return this.payments.detail(store, reservationId);
  }

  @Post('reservations/:reservationId/cancellation-fee')
  @HttpCode(200)
  @RequireBusinessPermission('guest_payment:charge')
  actOnFee(
    @CurrentStore() store: StoreContext,
    @IdParam('reservationId') reservationId: string,
    @ZodBody(feeActionInput) input: FeeActionInput,
  ): Promise<ReservationPaymentDetail> {
    return this.payments.actOnFee(store, reservationId, input);
  }

  @Post('payments/:paymentId/refunds')
  @HttpCode(200)
  @RequireBusinessPermission('guest_payment:refund')
  refund(
    @CurrentStore() store: StoreContext,
    @IdParam('paymentId') paymentId: string,
    @ZodBody(refundInput) input: RefundInput,
  ): Promise<ReservationPaymentDetail> {
    return this.payments.refund(store, paymentId, input);
  }
}

/** #2197 会社の受取口座 */
@Controller('v1/business/organizations/:organizationId/payment-account')
export class PaymentAccountController {
  constructor(private readonly accounts: PaymentAccounts) {}

  @Get()
  @RequireBusinessPermission('payout:read')
  read(
    @CurrentOrganization() { organizationId }: OrganizationContext,
  ): Promise<PaymentAccount> {
    return this.accounts.read(organizationId);
  }

  @Post('onboarding-link')
  @HttpCode(200)
  @RequireBusinessPermission('payout_account:write')
  open(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @CurrentLogin() login: Login,
  ): Promise<OnboardingLink> {
    return this.accounts.open(organizationId, login.email);
  }

  @Patch()
  @RequireBusinessPermission('payout_account:write')
  setPayoutSchedule(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(payoutScheduleInput) input: z.output<typeof payoutScheduleInput>,
  ): Promise<PaymentAccount> {
    return this.accounts.setPayoutSchedule(
      organizationId,
      input.payoutSchedule,
    );
  }

  @Put('stores')
  @RequireBusinessPermission('payout_account:write')
  setStores(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(accountStoresInput) input: z.output<typeof accountStoresInput>,
  ): Promise<PaymentAccount> {
    return this.accounts.setStores(organizationId, input.storeIds);
  }

  /** お試しのときだけ。本物では 404 */
  @Post('mock-state')
  @HttpCode(200)
  @RequireBusinessPermission('payout_account:write')
  setMockState(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(mockAccountInput) input: z.output<typeof mockAccountInput>,
  ): Promise<PaymentAccount> {
    return this.accounts.setMockState(organizationId, input.status);
  }
}
