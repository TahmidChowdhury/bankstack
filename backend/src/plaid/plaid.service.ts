import {
  requireRecordsEnabled,
  recordsEnabled,
} from '../financial-records/financial-records.availability';
import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import {
  financialAccounts,
  appendObservation,
} from '../financial-records/financial-records.repository';
import {
  decimal,
  observationFields,
} from '../financial-records/financial-records.rules';
import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import {
  Configuration,
  PlaidApi,
  PlaidEnvironments,
  Products,
  CountryCode,
  Transaction as PlaidTransaction,
  CustomSandboxTransaction,
} from 'plaid';
import { encrypt, decrypt } from './token-crypto';
import { SnapshotService } from '../snapshot/snapshot.service';

type SyncResult = {
  itemsProcessed: number;
  transactionsAdded: number;
  transactionsModified: number;
  transactionsRemoved: number;
  accountsUpdated: number;
  errors: string[];
};

@Injectable()
export class PlaidService {
  private readonly logger = new Logger(PlaidService.name);
  private readonly plaidClient: PlaidApi;

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly snapshotService: SnapshotService,
  ) {
    const env = this.configService.get<string>('PLAID_ENV', 'sandbox');
    const configuration = new Configuration({
      basePath: PlaidEnvironments[env],
      baseOptions: {
        headers: {
          'PLAID-CLIENT-ID': this.configService.get<string>('PLAID_CLIENT_ID'),
          'PLAID-SECRET': this.configService.get<string>('PLAID_SECRET'),
        },
      },
    });
    this.plaidClient = new PlaidApi(configuration);
  }

  async createLinkToken(userId: string): Promise<string> {
    try {
      const response = await this.plaidClient.linkTokenCreate({
        user: { client_user_id: userId },
        client_name: 'BankStack',
        products: [Products.Transactions],
        country_codes: [CountryCode.Us],
        language: 'en',
      });
      return response.data.link_token;
    } catch (error) {
      this.logPlaidError('createLinkToken', error);
      throw error;
    }
  }

  async exchangePublicToken(
    publicToken: string,
    institutionName: string,
  ): Promise<void> {
    requireRecordsEnabled();
    let accessToken: string;
    let itemId: string;

    try {
      const exchangeResponse = await this.plaidClient.itemPublicTokenExchange({
        public_token: publicToken,
      });
      accessToken = exchangeResponse.data.access_token;
      itemId = exchangeResponse.data.item_id;
    } catch (error) {
      this.logPlaidError('itemPublicTokenExchange', error);
      throw error;
    }

    // Persist PlaidItem with encrypted access token
    const plaidItem = await this.prisma.plaidItem.upsert({
      where: { plaidItemId: itemId },
      update: {
        accessToken: encrypt(accessToken),
        institution: institutionName,
        status: 'ACTIVE',
      },
      create: {
        plaidItemId: itemId,
        institution: institutionName,
        accessToken: encrypt(accessToken),
        status: 'ACTIVE',
      },
    });

    // Upsert accounts and link to this PlaidItem
    try {
      const accountsResponse = await this.plaidClient.accountsGet({
        access_token: accessToken,
      });
      for (const account of accountsResponse.data.accounts) {
        const saved = await this.prisma.account.upsert({
          where: { plaidAccountId: account.account_id },
          update: { plaidItemId: plaidItem.id },
          create: {
            plaidAccountId: account.account_id,
            name: account.name,
            type: account.type,
            subtype: account.subtype ?? null,
            institution: institutionName,
            currentBalance: account.balances.current ?? null,
            availableBalance: account.balances.available ?? null,
            creditLimit: account.balances.limit ?? null,
            plaidItemId: plaidItem.id,
          },
        });
        await this.captureProviderBalance(saved.id, account.balances);
      }
    } catch (error) {
      this.logPlaidError('accountsGet (post-exchange)', error);
      throw error;
    }

    // Initial transaction sync — failure is non-fatal; item is already persisted
    try {
      await this.syncItem(plaidItem.id, accessToken, null);
    } catch (error) {
      this.logger.warn(
        `Initial sync failed for item ${itemId}: ${String(error)}`,
      );
    }

    this.logger.log(`Linked and synced item ${itemId} (${institutionName})`);
  }

  // ─── Sync all active items ─────────────────────────────────────────────────

  async syncAll(): Promise<SyncResult> {
    requireRecordsEnabled();
    const result: SyncResult = {
      itemsProcessed: 0,
      transactionsAdded: 0,
      transactionsModified: 0,
      transactionsRemoved: 0,
      accountsUpdated: 0,
      errors: [],
    };

    const items = await this.prisma.plaidItem.findMany({
      where: { status: 'ACTIVE' },
    });

    this.logger.log(`syncAll: found ${items.length} active item(s)`);

    for (const item of items) {
      let accessToken: string;
      try {
        accessToken = decrypt(item.accessToken);
      } catch {
        result.errors.push(
          `${item.institution}: failed to decrypt access token`,
        );
        this.logger.error(
          `syncAll: failed to decrypt token for ${item.institution} (${item.plaidItemId})`,
        );
        continue;
      }

      try {
        const itemResult = await this.syncItem(
          item.id,
          accessToken,
          item.syncCursor,
        );
        result.itemsProcessed++;
        result.transactionsAdded += itemResult.added;
        result.transactionsModified += itemResult.modified;
        result.transactionsRemoved += itemResult.removed;
        result.accountsUpdated += itemResult.accountsUpdated;
        result.errors.push(...itemResult.balanceErrors);
        this.logger.log(
          `syncItem ${item.plaidItemId} (${item.institution}): ` +
            `+${itemResult.added} added, ${itemResult.modified} modified, ${itemResult.removed} removed, ` +
            `${itemResult.accountsUpdated} balances updated`,
        );
      } catch (error) {
        result.errors.push(
          `${item.institution}: ${this.plaidErrorMessage(error)}`,
        );
        this.logger.error(
          `syncItem failed for ${item.institution}: ${this.plaidErrorMessage(error)}`,
        );
        if (this.isLoginRequired(error)) {
          await this.prisma.plaidItem.update({
            where: { id: item.id },
            data: { status: 'LOGIN_REQUIRED' },
          });
        }
      }
    }

    this.logger.log(
      `syncAll complete: ${result.itemsProcessed} items, ` +
        `+${result.transactionsAdded} added, ${result.transactionsModified} modified, ${result.transactionsRemoved} removed`,
    );
    return result;
  }

  // ─── Sync a single item via cursor-based transactionsSync ─────────────────

  private async syncItem(
    plaidItemDbId: string,
    accessToken: string,
    cursor: string | null,
  ): Promise<{
    added: number;
    modified: number;
    removed: number;
    accountsUpdated: number;
    balanceErrors: string[];
  }> {
    let added = 0;
    let modified = 0;
    let removed = 0;
    let accountsUpdated = 0;
    const balanceErrors: string[] = [];
    let currentCursor = cursor ?? undefined;
    let hasMore = true;

    while (hasMore) {
      const response = await this.plaidClient.transactionsSync({
        access_token: accessToken,
        cursor: currentCursor,
        count: 500,
      });

      const data = response.data;

      for (const tx of data.added) {
        await this.upsertTransaction(tx);
        added++;
      }

      for (const tx of data.modified) {
        await this.upsertTransaction(tx);
        modified++;
      }

      if (data.removed.length > 0) {
        const removedIds = data.removed
          .map((r) => r.transaction_id)
          .filter((id): id is string => !!id);
        if (removedIds.length > 0) {
          const deleteResult = await this.prisma.transaction.updateMany({
            where: { plaidTransactionId: { in: removedIds } },
            data: { providerRemovedAt: new Date() },
          });
          removed += deleteResult.count;
        }
      }

      currentCursor = data.next_cursor;
      hasMore = data.has_more;
    }

    // Cached balances are provider evidence, not proof of funds observed now.
    try {
      const accountsResp = await this.plaidClient.accountsGet({
        access_token: accessToken,
      });
      for (const account of accountsResp.data.accounts) {
        const saved = await this.prisma.account.findUnique({
          where: { plaidAccountId: account.account_id },
        });
        if (saved) {
          await this.captureProviderBalance(saved.id, account.balances);
          accountsUpdated++;
        }
      }
    } catch (error) {
      this.logPlaidError('accountsGet (balance refresh during sync)', error);
      balanceErrors.push(
        'Transaction sync completed, but account balance refresh failed; available funds were not refreshed.',
      );
    }

    await this.prisma.plaidItem.update({
      where: { id: plaidItemDbId },
      data: {
        syncCursor: currentCursor,
        lastSyncedAt: new Date(),
        status: 'ACTIVE',
      },
    });

    return { added, modified, removed, accountsUpdated, balanceErrors };
  }

  // ─── Upsert a Plaid transaction into local DB ──────────────────────────────

  private async upsertTransaction(tx: PlaidTransaction): Promise<void> {
    const accountRow = await this.prisma.account.findUnique({
      where: { plaidAccountId: tx.account_id },
      select: { id: true },
    });

    if (!accountRow) {
      // Do not advance the cursor past data that could not be persisted.
      throw new BadRequestException(
        'A synced transaction has no local account mapping; cursor was not advanced. Review the linked account coverage.',
      );
    }

    const category =
      tx.personal_finance_category?.primary ??
      (tx.category ? tx.category[0] : null) ??
      null;

    await this.prisma.transaction.upsert({
      where: { plaidTransactionId: tx.transaction_id },
      update: {
        providerRemovedAt: null,
        amount: tx.amount,
        date: new Date(tx.date),
        merchantName: tx.merchant_name ?? tx.name ?? null,
        category,
        description: tx.name ?? null,
        pending: tx.pending ?? false,
      },
      create: {
        plaidTransactionId: tx.transaction_id,
        accountId: accountRow.id,
        amount: tx.amount,
        date: new Date(tx.date),
        merchantName: tx.merchant_name ?? tx.name ?? null,
        category,
        description: tx.name ?? null,
        pending: tx.pending ?? false,
      },
    });
  }

  // ─── Sandbox-only: create custom transactions for testing sync ─────────────

  async sandboxCreateTransactions(plaidItemId: string): Promise<{
    ok: boolean;
    plaidItemId: string;
    transactionsCreated: number;
  }> {
    const env = this.configService.get<string>('PLAID_ENV', 'sandbox');
    if (env !== 'sandbox') {
      throw new ForbiddenException(
        'Sandbox transaction creation is only available in sandbox environment',
      );
    }

    const item = await this.prisma.plaidItem.findUnique({
      where: { plaidItemId },
    });
    if (!item) {
      throw new NotFoundException(`PlaidItem not found: ${plaidItemId}`);
    }

    const accessToken = decrypt(item.accessToken);
    const today = new Date().toISOString().split('T')[0];

    const transactions: CustomSandboxTransaction[] = [
      {
        date_transacted: today,
        date_posted: today,
        amount: 4.5,
        description: 'Sandbox Coffee',
      },
      {
        date_transacted: today,
        date_posted: today,
        amount: 52.3,
        description: 'Sandbox Gas',
      },
    ];

    try {
      await this.plaidClient.sandboxTransactionsCreate({
        access_token: accessToken,
        transactions,
      });
    } catch (error) {
      this.logPlaidError('sandboxTransactionsCreate', error);
      throw error;
    }

    // Reset cursor so the next sync replays from scratch and picks up the created transactions.
    // (Plaid sandbox: created transactions only appear when cursor=null; transactionsRefresh clears them)
    await this.prisma.plaidItem.update({
      where: { plaidItemId },
      data: { syncCursor: null },
    });

    this.logger.log(
      `sandboxCreateTransactions: created ${transactions.length} transaction(s) for ${item.institution} (${plaidItemId})`,
    );
    return { ok: true, plaidItemId, transactionsCreated: transactions.length };
  }

  // ─── Sandbox-only: force transaction refresh for testing sync ────────────

  async sandboxRefresh(
    plaidItemId: string,
  ): Promise<{ ok: boolean; plaidItemId: string }> {
    const env = this.configService.get<string>('PLAID_ENV', 'sandbox');
    if (env !== 'sandbox') {
      throw new ForbiddenException(
        'Sandbox refresh is only available in sandbox environment',
      );
    }

    const item = await this.prisma.plaidItem.findUnique({
      where: { plaidItemId },
    });
    if (!item) {
      throw new NotFoundException(`PlaidItem not found: ${plaidItemId}`);
    }

    const accessToken = decrypt(item.accessToken);
    // Signal Plaid to generate new sandbox transaction activity
    await this.plaidClient.transactionsRefresh({ access_token: accessToken });

    this.logger.log(
      `sandboxRefresh: triggered for ${item.institution} (${plaidItemId})`,
    );
    return { ok: true, plaidItemId };
  }

  // ─── Items list for UI ─────────────────────────────────────────────────────

  async deleteItem(id: string) {
    // Disconnect locally and discard credentials; all financial history stays linked.
    await this.prisma.plaidItem.update({
      where: { id },
      data: { status: 'DISCONNECTED', accessToken: '' },
    });
  }

  async getItems() {
    return this.prisma.plaidItem.findMany({
      select: {
        id: true,
        plaidItemId: true,
        institution: true,
        status: true,
        lastSyncedAt: true,
        createdAt: true,
        _count: { select: { accounts: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async getAccounts() {
    const accounts = await financialAccounts(this.prisma);
    const ids = [
      ...new Set(
        accounts.map((a) => a.plaidItemId).filter((id): id is string => !!id),
      ),
    ];
    const items = ids.length
      ? await this.prisma.plaidItem.findMany({
          where: { id: { in: ids } },
          select: { id: true, lastSyncedAt: true },
        })
      : [];
    return accounts.map((account) => ({
      ...account,
      lastSyncedAt:
        items.find((item) => item.id === account.plaidItemId)?.lastSyncedAt ??
        null,
    }));
  }

  async updateAccount(
    id: string,
    data: {
      name?: string;
      currentBalance?: number | null;
      availableBalance?: number | null;
      creditLimit?: number | null;
      apr?: number | null;
      minimumPayment?: number | null;
      dueDayOfMonth?: number | null;
    },
  ) {
    requireRecordsEnabled();
    const existing = await this.prisma.account.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Account "${id}" was not found.`);
    }
    const allowed = [
      'name',
      'currentBalance',
      'availableBalance',
      'creditLimit',
      'apr',
      'minimumPayment',
      'dueDayOfMonth',
    ];
    if (Object.keys(data).some((k) => !allowed.includes(k)))
      throw new BadRequestException('Unsupported account field.');
    const facts: Record<string, string | number | null> = {};
    for (const field of observationFields) {
      const key = field === 'balance' ? 'currentBalance' : field;
      if (!Object.hasOwn(data, key)) continue;
      const value = (data as Record<string, unknown>)[key];
      if (field === 'dueDayOfMonth') {
        if (
          value !== null &&
          (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 31)
        )
          throw new BadRequestException('Invalid due day.');
        facts[field] = value as number | null;
      } else facts[field] = decimal(value, field === 'apr' ? 6 : 2);
      if (
        (field === 'apr' ||
          field === 'minimumPayment' ||
          field === 'creditLimit') &&
        facts[field] !== null &&
        (Number(facts[field]) < 0 ||
          (field === 'apr' && Number(facts[field]) > 100))
      )
        throw new BadRequestException('Invalid debt terms.');
    }
    if (
      data.name !== undefined &&
      (typeof data.name !== 'string' || !data.name.trim())
    )
      throw new BadRequestException('Invalid name.');
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(74109262)`;
      const prior = await tx.accountObservation.count({
        where: { accountId: id },
      });
      if (!prior)
        await appendObservation(tx, {
          accountId: id,
          effectiveAt: existing.updatedAt,
          source: 'legacy account before edit; balance date unverified',
          verification: 'legacy',
          fields: [
            'balance',
            'availableBalance',
            'creditLimit',
            'apr',
            'minimumPayment',
            'dueDayOfMonth',
          ],
          balance: existing.currentBalance,
          availableBalance: existing.availableBalance,
          creditLimit: existing.creditLimit,
          apr: existing.apr,
          minimumPayment: existing.minimumPayment,
          dueDayOfMonth: existing.dueDayOfMonth,
          idempotencyKey: `legacy:${id}`,
        });
      if (Object.keys(facts).length)
        await appendObservation(tx, {
          accountId: id,
          effectiveAt: new Date(),
          source: 'manual account edit',
          verification: 'user_reported',
          fields: Object.keys(facts),
          ...facts,
          idempotencyKey: randomUUID(),
        });
      // The old fields remain a compatibility cache. Authoritative reads use observations.
      const cache = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [
          k,
          typeof v === 'string' && k !== 'name' ? Number(v) : v,
        ]),
      );
      await tx.account.update({ where: { id }, data: cache });
    });
    await this.snapshotService.takeSnapshotNow('account-update');
    return (await financialAccounts(this.prisma)).find((a) => a.id === id);
  }

  async getTransactions(accountId?: string) {
    return this.prisma.transaction.findMany({
      where: accountId ? { accountId } : undefined,
      select: {
        id: true,
        plaidTransactionId: true,
        accountId: true,
        amount: true,
        date: true,
        merchantName: true,
        category: true,
        description: true,
        pending: true,
        createdAt: true,
        ...(recordsEnabled() ? { providerRemovedAt: true } : {}),
        account: {
          select: {
            id: true,
            plaidAccountId: true,
            plaidItemId: true,
            name: true,
            type: true,
            subtype: true,
            institution: true,
            currentBalance: true,
            availableBalance: true,
            creditLimit: true,
            minimumPayment: true,
            dueDayOfMonth: true,
            apr: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
      orderBy: { date: 'desc' },
      take: 100,
    });
  }

  private async captureProviderBalance(
    id: string,
    balances: {
      current: number | null;
      available: number | null;
      limit: number | null;
      last_updated_datetime?: string | null;
    },
  ) {
    const retrievedAt = new Date();
    const timestamp = balances.last_updated_datetime;
    const providerDate = timestamp ? new Date(timestamp) : null;
    const dated =
      providerDate &&
      Number.isFinite(providerDate.getTime()) &&
      providerDate <= retrievedAt;
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(74109262)`;
      const prior = await tx.account.findUniqueOrThrow({ where: { id } });
      if (!(await tx.accountObservation.count({ where: { accountId: id } })))
        await appendObservation(tx, {
          accountId: id,
          effectiveAt: prior.updatedAt,
          source: 'legacy account; balance date unverified',
          verification: 'legacy',
          fields: [
            'balance',
            'availableBalance',
            'creditLimit',
            'apr',
            'minimumPayment',
            'dueDayOfMonth',
          ],
          balance: prior.currentBalance,
          availableBalance: prior.availableBalance,
          creditLimit: prior.creditLimit,
          apr: prior.apr,
          minimumPayment: prior.minimumPayment,
          dueDayOfMonth: prior.dueDayOfMonth,
          idempotencyKey: `legacy:${id}`,
        });
      await appendObservation(tx, {
        accountId: id,
        // Undated cache uses a storage timestamp only; verification prevents treating it as observation evidence.
        effectiveAt: dated ? providerDate : retrievedAt,
        source: dated
          ? 'Plaid retrieval; provider balance update timestamp; lender statement date unavailable'
          : 'Plaid cached balance; source observation date unknown',
        verification: dated ? 'provider_reported' : 'provider_undated',
        fields: ['balance', 'availableBalance', 'creditLimit'],
        balance: decimal(balances.current),
        availableBalance: decimal(balances.available),
        creditLimit: decimal(balances.limit),
        idempotencyKey: randomUUID(),
      });
      await tx.account.update({
        where: { id },
        data: {
          currentBalance: balances.current,
          availableBalance: balances.available,
          creditLimit: balances.limit,
        },
      });
    });
  }

  // ─── Error helpers ─────────────────────────────────────────────────────────

  private isLoginRequired(error: unknown): boolean {
    const data = (error as { response?: { data?: { error_code?: string } } })
      .response?.data;
    return data?.error_code === 'ITEM_LOGIN_REQUIRED';
  }

  private plaidErrorMessage(error: unknown): string {
    const data = (
      error as {
        response?: { data?: { error_message?: string; error_code?: string } };
      }
    ).response?.data;
    return data?.error_message ?? data?.error_code ?? String(error);
  }

  private logPlaidError(context: string, error: unknown): void {
    const response = (
      error as { response?: { status?: number; data?: unknown } }
    ).response;
    this.logger.error(
      `[${context}] Plaid request failed`,
      JSON.stringify({
        status: response?.status ?? null,
        data: response?.data ?? null,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
