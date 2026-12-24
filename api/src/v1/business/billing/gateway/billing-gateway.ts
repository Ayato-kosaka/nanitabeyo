/**
 * #2197 当社の口座での請求（店舗 → 当社の利用料）の相手との境目。
 *
 * 【設計】
 * - 金額は当社の DB が計算して決め、相手には «請求書の発行と引き落とし» だけを頼む。
 *   合計が DB と 1 でも違えば、確定させずに止める。
 * - 発行と引き落としを分ける。発行した番号を書き留めてから引き落とすので、途中で落ちても二重に請求しない。
 * - 発行時の発行者・登録番号・宛名の写しは、相手の請求書が持つ。確定した請求書は後から変わらない。
 */
import type { TestCard } from '@shared/contracts/payments';
import type { GatewayProvider } from '../../payments/gateway/payment-gateway';

export type InvoiceIssuer = {
  name: string;
  address: string | null;
  /** 適格請求書発行事業者の登録番号（T + 13 桁）。登録が済むまでは null */
  registrationNumber: string | null;
};
export type IssueInvoice = {
  /** こちらの請求書の番号。相手の側で、同じ請求書が 2 枚できていないかを確かめる */
  invoiceId: string;
  customerId: string;
  currency: string;
  issuer: InvoiceIssuer;
  /** 対象期間などの注記 */
  note: string;
  lines: readonly {
    name: string;
    amountMinor: number;
    taxRateBp: number;
    taxMinor: number;
  }[];
  totalMinor: number;
};
export type InvoiceState = {
  id: string;
  /** こちらの請求書の番号 */
  invoiceId: string | null;
  status: 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
  totalMinor: number;
  number: string | null;
  issuer: InvoiceIssuer;
  billingName: string | null;
  pdfUrl: string | null;
  paidMs: number | null;
  /** 引き落としを試した回数 */
  attempts: number;
  /** 直近の引き落としが断られた理由 */
  failureCode: string | null;
};
export type CardSetup = {
  id: string;
  customerId: string | null;
  isSaved: boolean;
  clientSecret: string | null;
  paymentMethodId: string | null;
  card: { brand: string; last4: string } | null;
  failureCode: string | null;
};

/** 相手の合計が DB と違う。確定させず、人が確かめる */
export class InvoiceTotalMismatch extends Error {
  constructor(
    readonly expectedMinor: number,
    readonly actualMinor: number,
  ) {
    super('INVOICE_TOTAL_MISMATCH');
  }
}

export interface BillingGateway {
  readonly provider: GatewayProvider;
  readonly publishableKey: string | null;
  createCustomer(input: {
    organizationId: string;
    name: string;
    email: string | null;
  }): Promise<string>;
  updateCustomer(
    customerId: string,
    input: { name: string; email: string | null },
  ): Promise<void>;
  createCardSetup(input: {
    customerId: string;
    idempotencyKey: string;
  }): Promise<CardSetup>;
  readCardSetup(id: string): Promise<CardSetup>;
  /** これからの引き落としに使うカード */
  setDefaultCard(customerId: string, paymentMethodId: string): Promise<void>;
  /** 発行して確定する。引き落とさない。同じ番号で何度呼んでも 1 枚 */
  issueInvoice(input: IssueInvoice): Promise<InvoiceState>;
  retrieveInvoice(id: string): Promise<InvoiceState>;
  /** 引き落とす。断られても例外にせず、いまの姿を返す */
  payInvoice(id: string, idempotencyKey: string): Promise<InvoiceState>;
}
/** お試しのときだけの操作 */
export interface BillingMockControls {
  enterSetupCard(
    setupId: string,
    card: TestCard,
    isAuthenticationRefused: boolean,
  ): Promise<CardSetup>;
}
