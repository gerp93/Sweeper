import { Database } from 'sql.js';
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
import { SimplefinStore } from '../simplefin/store';
import { SimplefinSyncResult } from '../../shared/types/simplefinStatus';
import { Services } from './handlers';

/**
 * Builds every service on one open database, exactly as the desktop app always did. Shared by the desktop app
 * (Local mode) and the headless server, so the two cannot wire things differently.
 *
 * `onSyncFinished` is told about each SimpleFIN import (the desktop app forwards it to its windows, the server
 * to every signed-in page).
 */
export function createServices(
  db: Database,
  simplefinStore: SimplefinStore,
  onSyncFinished: (result: SimplefinSyncResult) => void
): Services {
  const accountService = new AccountService(db);
  const accountAliasService = new AccountAliasService(db);
  const transactionService = new TransactionService(db);
  const importRuleService = new ImportRuleService(db);
  const importBatchService = new ImportBatchService(db);
  const balanceAnchorService = new BalanceAnchorService(db);
  const balanceService = new BalanceService(balanceAnchorService, transactionService);
  const helocSettingsService = new HelocSettingsService(db);
  const reconciliationService = new ReconciliationService(db, balanceService);
  const cashEntryService = new CashEntryService(db);
  const obligationService = new ObligationService(db);
  const recurringBillService = new RecurringBillService(db, transactionService);
  const projectionService = new ProjectionService(db, balanceService, obligationService, transactionService, recurringBillService);

  importRuleService.seedDefaultRules();
  const simplefinSyncService = new SimplefinSyncService(
    {
      db,
      accounts: accountService,
      aliases: accountAliasService,
      transactions: transactionService,
      rules: importRuleService,
      batches: importBatchService,
      obligations: obligationService,
      balances: balanceService,
      reconciliations: reconciliationService,
    },
    simplefinStore,
    onSyncFinished
  );

  return {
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
  };
}
