import { AccountService } from '../database/accountService';
import { AccountAliasService } from '../database/accountAliasService';
import { TransactionService } from '../database/transactionService';
import { ImportRuleService } from '../database/importRuleService';
import { ImportBatchService } from '../database/importBatchService';
import { BalanceAnchorService } from '../database/balanceAnchorService';
import { BalanceService } from '../database/balanceService';
import { HelocSettingsService } from '../database/helocSettingsService';
import { ReconciliationService } from '../database/reconciliationService';
import { CashEntryService } from '../database/cashEntryService';
import { ObligationService } from '../database/obligationService';
import { ProjectionService } from '../database/projectionService';
import { RecurringBillService } from '../database/recurringBillService';
import { SimplefinSyncService } from '../simplefin/syncService';
import { CreateAccountInput, UpdateAccountInput } from '../../shared/types/account';
import { CreateTransactionInput, UpdateTransactionInput } from '../../shared/types/transaction';
import { CreateImportRuleInput, UpdateImportRuleInput } from '../../shared/types/importRule';
import { CreateImportBatchInput } from '../../shared/types/importBatch';
import { CreateBalanceAnchorInput } from '../../shared/types/balanceAnchor';
import { UpdateHelocSettingsInput } from '../../shared/types/helocSettings';
import { CreateReconciliationInput } from '../../shared/types/reconciliation';
import { CreateCashEntryInput } from '../../shared/types/cashEntry';
import {
  CreateObligationInput,
  UpdateObligationInput,
  CreateObligationLineItemInput,
  UpdateObligationLineItemInput,
} from '../../shared/types/obligation';
import {
  CreateIncomeProjectionInput,
  UpdateIncomeProjectionInput,
  ProjectionScenarioOptions,
} from '../../shared/types/projection';
import { CreateRecurringBillInput, UpdateRecurringBillInput } from '../../shared/types/recurringBill';

// The one list of what the app can do, with no Electron in it. The desktop app registers each entry as an IPC
// channel (main.ts) and the headless server answers the same entries over HTTP (src/server): one definition,
// two ways in, so the two can never drift apart. A channel is "domain:method", and the page's API is
// window.electronAPI.<domain>.<method>, so the page needs no per-method wiring either (src/renderer/webApi.ts).

/** A channel handler: plain arguments in, a result (or a thrown Error) out. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Handler = (...args: any[]) => unknown;
export type HandlerMap = Record<string, Handler>;

export interface Services {
  accountService: AccountService;
  accountAliasService: AccountAliasService;
  transactionService: TransactionService;
  importRuleService: ImportRuleService;
  importBatchService: ImportBatchService;
  balanceAnchorService: BalanceAnchorService;
  balanceService: BalanceService;
  helocSettingsService: HelocSettingsService;
  reconciliationService: ReconciliationService;
  cashEntryService: CashEntryService;
  obligationService: ObligationService;
  projectionService: ProjectionService;
  recurringBillService: RecurringBillService;
  simplefinSyncService: SimplefinSyncService;
}

export function createHandlers(services: Services): HandlerMap {
  const {
    accountService,
    accountAliasService,
    transactionService,
    importRuleService,
    importBatchService,
    balanceAnchorService,
    balanceService,
    helocSettingsService,
    reconciliationService,
    cashEntryService,
    obligationService,
    projectionService,
    recurringBillService,
    simplefinSyncService,
  } = services;
  const handlers: HandlerMap = {};
  const handle = (channel: string, fn: Handler): void => {
    handlers[channel] = fn;
  };

  // Account handlers
  handle('accounts:getAll', () => accountService.getAllAccounts());
  handle('accounts:getById', (id: string) => accountService.getAccountById(id));
  handle('accounts:create', (input: CreateAccountInput) => accountService.createAccount(input));
  handle('accounts:update', (id: string, input: UpdateAccountInput) => accountService.updateAccount(id, input));
  handle('accounts:delete', (id: string) => {
    accountService.deleteAccount(id);
    return { success: true };
  });
  handle('accounts:merge', (sourceId: string, targetId: string, memo?: string | null) =>
    accountService.mergeAccounts(sourceId, targetId, memo)
  );

  // Account alias handlers
  handle('accountAliases:getAll', () => accountAliasService.getAllAliases());
  handle('accountAliases:getForAccount', (accountId: string) =>
    accountAliasService.getAliasesForAccount(accountId)
  );
  handle('accountAliases:create', (accountId: string, rawName: string) =>
    accountAliasService.createAlias(accountId, rawName)
  );
  handle('accountAliases:delete', (id: string) => {
    accountAliasService.deleteAlias(id);
    return { success: true };
  });

  // Transaction handlers
  handle('transactions:getAll', () => transactionService.getAllTransactions());
  handle('transactions:getById', (id: string) => transactionService.getTransactionById(id));
  handle('transactions:create', (input: CreateTransactionInput) => transactionService.createTransaction(input));
  handle('transactions:createBulk', (inputs: CreateTransactionInput[]) =>
    transactionService.createTransactionsBulk(inputs)
  );
  handle('transactions:update', (id: string, input: UpdateTransactionInput) =>
    transactionService.updateTransaction(id, input)
  );
  handle('transactions:delete', (id: string) => {
    transactionService.deleteTransaction(id);
    return { success: true };
  });

  // Import rule handlers
  handle('importRules:getAll', () => importRuleService.getAllRules());
  handle('importRules:getActive', () => importRuleService.getActiveRules());
  handle('importRules:create', (input: CreateImportRuleInput) => importRuleService.createRule(input));
  handle('importRules:update', (id: string, input: UpdateImportRuleInput) =>
    importRuleService.updateRule(id, input)
  );
  handle('importRules:delete', (id: string) => {
    importRuleService.deleteRule(id);
    return { success: true };
  });

  // Import batch handlers
  handle('importBatches:getAll', () => importBatchService.getAllBatches());
  handle('importBatches:create', (input: CreateImportBatchInput) => importBatchService.createBatch(input));

  // SimpleFIN automated import. The setup token goes in once; the access it is traded for
  // never comes back out through IPC.
  handle('simplefin:getStatus', () => simplefinSyncService.getStatus());
  handle('simplefin:connect', (setupToken: string) => simplefinSyncService.connect(String(setupToken ?? '')));
  handle('simplefin:setSelectedAccounts', (ids: string[]) =>
    simplefinSyncService.setSelectedAccounts(Array.isArray(ids) ? ids.map(String) : [])
  );
  handle('simplefin:setReconcileAccount', (id: string | null) =>
    simplefinSyncService.setReconcileAccount(typeof id === 'string' ? id : null)
  );
  handle('simplefin:syncNow', () => simplefinSyncService.sync());
  handle('simplefin:disconnect', () => simplefinSyncService.disconnect());

  // Balance anchor handlers
  handle('balanceAnchors:getAll', () => balanceAnchorService.getAllAnchors());
  handle('balanceAnchors:create', (input: CreateBalanceAnchorInput) => balanceAnchorService.createAnchor(input));
  handle('balanceAnchors:delete', (id: string) => {
    balanceAnchorService.deleteAnchor(id);
    return { success: true };
  });

  // Balance handler
  handle('balance:getSpendable', (asOf?: string) => balanceService.getSpendableBalance(asOf));

  // HELOC settings handlers
  handle('helocSettings:get', () => helocSettingsService.get());
  handle('helocSettings:update', (input: UpdateHelocSettingsInput) => helocSettingsService.update(input));
  handle('helocSettings:getFeeYears', () => helocSettingsService.getFeeYears());
  handle('helocSettings:markFeeYear', (year: number) => {
    helocSettingsService.markFeeYear(year);
    return { success: true };
  });
  handle('helocSettings:unmarkFeeYear', (year: number) => {
    helocSettingsService.unmarkFeeYear(year);
    return { success: true };
  });

  // Reconciliation handlers
  handle('reconciliations:getAll', () => reconciliationService.getAllReconciliations());
  handle('reconciliations:create', (input: CreateReconciliationInput) =>
    reconciliationService.createReconciliation(input)
  );
  handle('reconciliations:delete', (id: string) => {
    reconciliationService.deleteReconciliation(id);
    return { success: true };
  });

  // Cash tracker handlers
  handle('cashEntries:getAll', () => cashEntryService.getAllEntries());
  handle('cashEntries:create', (input: CreateCashEntryInput) => cashEntryService.createEntry(input));
  handle('cashEntries:delete', (id: string) => {
    cashEntryService.deleteEntry(id);
    return { success: true };
  });

  // Obligation handlers
  handle('obligations:getAll', () => obligationService.getAllObligations());
  handle('obligations:getTotal', () => obligationService.getTotalObligated());
  handle('obligations:create', (input: CreateObligationInput) => obligationService.createObligation(input));
  handle('obligations:update', (id: string, input: UpdateObligationInput) =>
    obligationService.updateObligation(id, input)
  );
  handle('obligations:delete', (id: string) => {
    obligationService.deleteObligation(id);
    return { success: true };
  });
  handle('obligations:clone', (id: string, newTargetDate: string | null) =>
    obligationService.cloneObligation(id, newTargetDate)
  );

  // Obligation line item handlers
  handle('obligationLineItems:create', (obligationId: string, input: CreateObligationLineItemInput) =>
    obligationService.createLineItem(obligationId, input)
  );
  handle('obligationLineItems:update', (id: string, input: UpdateObligationLineItemInput) =>
    obligationService.updateLineItem(id, input)
  );
  handle('obligationLineItems:delete', (id: string) => obligationService.deleteLineItem(id));
  handle('obligationLineItems:move', (id: string, direction: 'up' | 'down') =>
    obligationService.moveLineItem(id, direction)
  );

  // Projection handlers
  handle('projections:getAll', () => projectionService.getAllProjections());
  handle('projections:create', (input: CreateIncomeProjectionInput) =>
    projectionService.createProjection(input)
  );
  handle('projections:update', (id: string, input: UpdateIncomeProjectionInput) =>
    projectionService.updateProjection(id, input)
  );
  handle('projections:delete', (id: string) => {
    projectionService.deleteProjection(id);
    return { success: true };
  });
  handle(
    'projections:getProjectedBalance',
    (targetDate: string, excludedIds?: string[], options?: ProjectionScenarioOptions) =>
      projectionService.getProjectedBalance(targetDate, excludedIds, options)
  );
  handle(
    'projections:getSeries',
    (months: number, excludedIds?: string[], options?: ProjectionScenarioOptions) =>
      projectionService.getProjectionSeries(months, excludedIds, options)
  );
  handle(
    'projections:getMonthlyIncomeOccurrences',
    (monthStart: string, monthEnd: string, excludedIds?: string[]) =>
      projectionService.getMonthlyIncomeOccurrences(monthStart, monthEnd, excludedIds)
  );

  // Recurring bill handlers
  handle('recurringBills:getAll', () => recurringBillService.getAllBills());
  handle('recurringBills:create', (input: CreateRecurringBillInput) =>
    recurringBillService.createBill(input)
  );
  handle('recurringBills:update', (id: string, input: UpdateRecurringBillInput) =>
    recurringBillService.updateBill(id, input)
  );
  handle('recurringBills:delete', (id: string) => {
    recurringBillService.deleteBill(id);
    return { success: true };
  });
  handle('recurringBills:getMonthlyOccurrences', (monthStart: string, monthEnd: string) =>
    recurringBillService.getMonthlyBillOccurrences(monthStart, monthEnd)
  );
  handle('recurringBills:dismissOccurrence', (billId: string, expectedDate: string) => {
    recurringBillService.dismissOccurrence(billId, expectedDate);
    return { success: true };
  });
  handle('recurringBills:getExpectedTotal', (windowStart: string, windowEnd: string) =>
    recurringBillService.getExpectedBillTotal(windowStart, windowEnd)
  );
  handle('recurringBills:findCandidateMatches', (transactionIds: string[]) =>
    recurringBillService.findCandidateMatches(transactionIds)
  );
  handle('recurringBills:getAmountInfo', () => recurringBillService.getAmountInfo());
  handle('recurringBills:getNextDueDates', () => recurringBillService.getNextDueDates());

  return handlers;
}
