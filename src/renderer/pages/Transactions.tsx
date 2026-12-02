import { CSSProperties, useEffect, useMemo, useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Transaction, CreateTransactionInput } from '../../shared/types/transaction';
import { Account } from '../../shared/types/account';
import { SpendableBalance } from '../../shared/types/balanceAnchor';
import { Reconciliation } from '../../shared/types/reconciliation';
import { HelocSettings } from '../../shared/types/helocSettings';
import { Obligation } from '../../shared/types/obligation';
import { RecurringBill, RecurringBillOccurrence } from '../../shared/types/recurringBill';
import { IncomeProjection, IncomeProjectionOccurrence } from '../../shared/types/projection';
import { syncAutoDetectedBills } from '../utils/autoDetectBills';
import TransactionForm from '../components/TransactionForm';
import MonthNavSidebar from '../components/MonthNavSidebar';
import { useRightSidebarSheet, useSetRightSidebar } from '../context/RightSidebarContext';
import { useIsMobile } from '../utils/useMediaQuery';
import { LedgerItemModel, Marker, MobileLedgerList, SheetModel, TransactionSheet } from '../components/MobileLedger';
import { reconciledThrough } from '../utils/reconciliation';
import {
  formatCurrency,
  formatDate,
  monthKey,
  monthLabel,
  todayIso,
  shiftMonthKey,
  firstDayOfMonth,
  lastDayOfMonth,
  addDaysIso,
  daysBetween,
} from '../utils/format';

// How far past today's start of the rolling window (for the top "due soon / past due" banner
// and for the ledger row urgency labels) reaches back for overdue items and forward for
// upcoming ones. Independent of whichever month the ledger happens to be showing.
const OVERDUE_LOOKBACK_DAYS = 14;
const UPCOMING_LOOKAHEAD_DAYS = 7;
// A bill due within this many days (but not today/tomorrow, which get their own wording) reads
// as "due soon" instead of the generic "expected".
const DUE_SOON_DAYS = 5;

function dueStatusText(expectedDate: string, overdue: boolean): string {
  if (overdue) return `past due — expected ${formatDate(expectedDate)}`;
  const days = daysBetween(todayIso(), expectedDate);
  if (days <= 0) return 'due today';
  if (days === 1) return 'due tomorrow';
  if (days <= DUE_SOON_DAYS) return 'due soon';
  return 'expected';
}

// "Wed, Dec 2": the heading a day's rows sit under in the phone's list.
function dayHeading(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

type ViewMode = 'month' | 'all';
type SortKey = 'date' | 'account' | 'amount';
type SortDir = 'asc' | 'desc';

type LedgerRow =
  | { kind: 'real'; tx: Transaction }
  | { kind: 'virtualBill'; occurrence: RecurringBillOccurrence }
  | { kind: 'virtualIncome'; occurrence: IncomeProjectionOccurrence };

// What a tap on a row of the phone's list opened: a real transaction, or a pencilled-in bill / paycheck.
type SheetTarget =
  | { kind: 'real'; tx: Transaction; balance?: number }
  | { kind: 'virtualBill'; occurrence: RecurringBillOccurrence; balance: number }
  | { kind: 'virtualIncome'; occurrence: IncomeProjectionOccurrence; balance: number };

interface PendingPrefill {
  date: string;
  description: string;
  accountId: string | null;
  amount: number;
  recurringBillId?: string | null;
}

interface Filters {
  description: string;
  accountId: string;
  memo: string;
  dateFrom: string;
  dateTo: string;
  amountMin: string;
  amountMax: string;
}

const EMPTY_FILTERS: Filters = {
  description: '',
  accountId: '',
  memo: '',
  dateFrom: '',
  dateTo: '',
  amountMin: '',
  amountMax: '',
};

const PAGE_SIZE_OPTIONS = [25, 50, 100, 250];

const MEMO_INPUT_STYLE: CSSProperties = {
  width: '100%',
  padding: '4px 6px',
  border: '1px solid transparent',
  borderRadius: 6,
  background: 'transparent',
  fontSize: 13,
};

const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: 'date:desc', label: 'Date — newest first' },
  { value: 'date:asc', label: 'Date — oldest first' },
  { value: 'amount:desc', label: 'Amount — high to low' },
  { value: 'amount:asc', label: 'Amount — low to high' },
  { value: 'account:asc', label: 'Account — A to Z' },
  { value: 'account:desc', label: 'Account — Z to A' },
];

interface SpendPoint {
  day: number;
  actual: number;
  projected: number;
}

// A cumulative "burn-up" of spending across the days of the month: dollars actually spent so far
// (solid line) versus that same total plus still-outstanding bills once they land (dashed line).
// Deliberately spend-only -- income and the starting balance already have their own charts above
// this one, and mixing them in here would turn "how fast am I spending" back into a balance chart.
function SpendingBurnUpChart({
  points,
  todayDay,
  showProjected,
  compact,
}: {
  points: SpendPoint[];
  todayDay: number | null;
  showProjected: boolean;
  // A phone: a line chart needs no more than a screen's width (a point per 18px would be wider than the phone and
  // shrink the labels to nothing), so it is drawn at a fixed 360 and its text stays readable.
  compact: boolean;
}) {
  const height = 160;
  const paddingTop = 16;
  const paddingBottom = 22;
  const paddingX = 6;
  const plotHeight = height - paddingTop - paddingBottom;
  const width = compact ? 360 : Math.max(360, points.length * 18);
  const plotWidth = width - paddingX * 2;

  const maxVal = Math.max(...points.map((p) => Math.max(p.actual, p.projected)), 1);
  const lastDay = points.length > 0 ? points[points.length - 1].day : 1;
  const xFor = (day: number) => paddingX + ((day - 1) / Math.max(1, lastDay - 1)) * plotWidth;
  const yFor = (v: number) => paddingTop + plotHeight - (v / maxVal) * plotHeight;

  const pathFor = (key: 'actual' | 'projected') =>
    points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(p.day).toFixed(1)} ${yFor(p[key]).toFixed(1)}`).join(' ');

  const last = points[points.length - 1];

  return (
    <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height, display: 'block' }}>
      <line x1={paddingX} y1={yFor(0)} x2={width - paddingX} y2={yFor(0)} stroke="var(--color-border)" strokeWidth={1} />
      {todayDay != null && (
        <line
          x1={xFor(todayDay)}
          y1={paddingTop}
          x2={xFor(todayDay)}
          y2={yFor(0)}
          stroke="var(--color-border)"
          strokeWidth={1}
          strokeDasharray="2 3"
        />
      )}
      {showProjected && (
        <path d={pathFor('projected')} fill="none" stroke="var(--color-accent-red)" strokeWidth={1.5} strokeDasharray="4 3" opacity={0.6} />
      )}
      <path d={pathFor('actual')} fill="none" stroke="var(--color-accent-red)" strokeWidth={2} />
      <text x={xFor(points[0]?.day ?? 1)} y={height - 6} fontSize={10} fill="var(--color-accent-blue)">
        Day {points[0]?.day ?? 1}
      </text>
      <text x={xFor(lastDay)} y={height - 6} textAnchor="end" fontSize={10} fill="var(--color-accent-blue)">
        Day {lastDay}
      </text>
      {last && (
        <text
          x={width - paddingX}
          y={Math.max(paddingTop + 8, yFor(last.actual) - 6)}
          textAnchor="end"
          fontSize={10}
          fontWeight={600}
          fill="var(--color-accent-red)"
        >
          {formatCurrency(last.actual)}
        </text>
      )}
      {showProjected && last && Math.round(last.projected * 100) !== Math.round(last.actual * 100) && (
        <text
          x={width - paddingX}
          y={Math.min(height - paddingBottom - 4, yFor(last.projected) + 12)}
          textAnchor="end"
          fontSize={10}
          fontWeight={600}
          fill="var(--color-accent-red)"
          opacity={0.7}
        >
          {formatCurrency(last.projected)} projected
        </text>
      )}
    </svg>
  );
}

export default function Transactions() {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [reconciliations, setReconciliations] = useState<Reconciliation[]>([]);
  const [helocSettings, setHelocSettings] = useState<HelocSettings | null>(null);
  const [overallSpendable, setOverallSpendable] = useState<SpendableBalance | null>(null);
  const [obligations, setObligations] = useState<Obligation[]>([]);
  const [recurringBills, setRecurringBills] = useState<RecurringBill[]>([]);
  const [billOccurrences, setBillOccurrences] = useState<RecurringBillOccurrence[]>([]);
  const [incomeProjections, setIncomeProjections] = useState<IncomeProjection[]>([]);
  const [incomeOccurrences, setIncomeOccurrences] = useState<IncomeProjectionOccurrence[]>([]);
  // Independent of whichever month the ledger below is showing -- always "what's due relative
  // to real today", so it stays correct even while browsing a different month.
  const [urgentBillOccurrences, setUrgentBillOccurrences] = useState<RecurringBillOccurrence[]>([]);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [prefill, setPrefill] = useState<PendingPrefill | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);

  const [currentMonth, setCurrentMonth] = useState<string | null>(null);
  const [bom, setBom] = useState<SpendableBalance | null>(null);
  const [eom, setEom] = useState<SpendableBalance | null>(null);
  const [balancesLoading, setBalancesLoading] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const isMobile = useIsMobile();
  const [monthSheetOpen, setMonthSheetOpen] = useRightSidebarSheet();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sheetTarget, setSheetTarget] = useState<SheetTarget | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>('month');
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [sortKey, setSortKey] = useState<SortKey>('date');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(1);

  useEffect(() => {
    load();
  }, []);

  // An automated import can land while this page is open; reload so the new rows show.
  const reloadAfterSyncRef = useRef<() => void>(() => {});
  reloadAfterSyncRef.current = () => {
    void load();
    if (currentMonth) void loadBalances(currentMonth);
  };
  useEffect(
    () =>
      window.electronAPI.simplefin.onSyncFinished((result) => {
        if (result.ok && result.imported > 0) reloadAfterSyncRef.current();
      }),
    []
  );

  useEffect(() => {
    if (currentMonth) loadBalances(currentMonth);
  }, [currentMonth]);

  useEffect(() => {
    // Only the current or a future month gets pencilled-in reminders -- a past month should
    // show only what actually happened.
    if (currentMonth && currentMonth >= monthKey(todayIso())) {
      loadBillOccurrences(currentMonth);
      loadIncomeOccurrences(currentMonth);
    } else {
      setBillOccurrences([]);
      setIncomeOccurrences([]);
    }
  }, [currentMonth, recurringBills, incomeProjections]);

  useEffect(() => {
    loadUrgentBillOccurrences();
  }, [recurringBills]);

  useEffect(() => {
    setPage(1);
  }, [filters, pageSize, sortKey, sortDir, viewMode]);

  useSetRightSidebar(
    viewMode === 'month' ? (
      <MonthNavSidebar
        transactions={transactions}
        currentMonth={currentMonth}
        onSelectMonth={(month) => {
          setCurrentMonth(month);
          setMonthSheetOpen(false);
        }}
        // The collapse button is a desktop idea; on a phone the rail is a sheet that is always shown whole.
        collapsed={sidebarCollapsed && !isMobile}
        onToggleCollapsed={() => setSidebarCollapsed((c) => !c)}
      />
    ) : null,
    sidebarCollapsed && !isMobile
  );

  async function load() {
    setLoading(true);
    const [txs, accts, recons, heloc, spendable, obligationList, billList, projectionList] = await Promise.all([
      window.electronAPI.transactions.getAll(),
      window.electronAPI.accounts.getAll(),
      window.electronAPI.reconciliations.getAll(),
      window.electronAPI.helocSettings.get(),
      window.electronAPI.balance.getSpendable(),
      window.electronAPI.obligations.getAll(),
      window.electronAPI.recurringBills.getAll(),
      window.electronAPI.projections.getAll(),
    ]);

    // Silently create any confident, still-active recurring bill this history hasn't already
    // been checked for -- so a pattern can show up as a ledger reminder without ever needing a
    // visit to the Recurring Bills page first.
    const created = await syncAutoDetectedBills(txs, billList, accts);
    const finalBillList = created.length > 0 ? await window.electronAPI.recurringBills.getAll() : billList;

    setTransactions(txs);
    setAccounts(accts);
    setReconciliations(recons);
    setHelocSettings(heloc);
    setOverallSpendable(spendable);
    setObligations(obligationList);
    setRecurringBills(finalBillList);
    setIncomeProjections(projectionList);
    setLoading(false);

    if (currentMonth === null) {
      const mostRecent = txs.reduce<string | null>(
        (latest, tx) => (latest === null || tx.date > latest ? tx.date : latest),
        null
      );
      setCurrentMonth(mostRecent ? monthKey(mostRecent) : monthKey(todayIso()));
    }
  }

  async function loadBalances(month: string) {
    setBalancesLoading(true);
    const [bomBalance, eomBalance] = await Promise.all([
      window.electronAPI.balance.getSpendable(lastDayOfMonth(shiftMonthKey(month, -1))),
      window.electronAPI.balance.getSpendable(lastDayOfMonth(month)),
    ]);
    setBom(bomBalance);
    setEom(eomBalance);
    setBalancesLoading(false);
  }

  async function loadBillOccurrences(month: string) {
    const occurrences = await window.electronAPI.recurringBills.getMonthlyOccurrences(
      firstDayOfMonth(month),
      lastDayOfMonth(month)
    );
    setBillOccurrences(occurrences);
  }

  async function loadIncomeOccurrences(month: string) {
    const occurrences = await window.electronAPI.projections.getMonthlyIncomeOccurrences(
      firstDayOfMonth(month),
      lastDayOfMonth(month)
    );
    setIncomeOccurrences(occurrences);
  }

  // A rolling window anchored on real today, not on whichever month the ledger below happens to
  // be showing -- so "what's due soon" stays correct even while browsing a different month.
  async function loadUrgentBillOccurrences() {
    const today = todayIso();
    const windowStart = addDaysIso(today, -OVERDUE_LOOKBACK_DAYS);
    const windowEnd = addDaysIso(today, UPCOMING_LOOKAHEAD_DAYS);
    const occurrences = await window.electronAPI.recurringBills.getMonthlyOccurrences(windowStart, windowEnd);
    setUrgentBillOccurrences(
      occurrences.filter(
        (o) => o.status !== 'reconciled' && (o.status === 'overdue' || daysBetween(today, o.expectedDate) <= 1)
      )
    );
  }

  async function handleSave(input: CreateTransactionInput) {
    if (editing) {
      await window.electronAPI.transactions.update(editing.id, input);
    } else {
      await window.electronAPI.transactions.create(input);
    }
    setShowForm(false);
    setEditing(null);
    setPrefill(null);
    await load();
    if (currentMonth) await loadBalances(currentMonth);
  }

  function addRealTransactionForBill(occurrence: RecurringBillOccurrence) {
    setEditing(null);
    setPrefill({
      date: occurrence.expectedDate,
      description: occurrence.billLabel,
      accountId: recurringBills.find((b) => b.id === occurrence.billId)?.accountId ?? null,
      amount: occurrence.expectedAmount,
      recurringBillId: occurrence.billId,
    });
    setShowForm(true);
  }

  async function dismissBillOccurrence(occurrence: RecurringBillOccurrence) {
    if (!confirm(`Remove the pencilled-in "${occurrence.billLabel}" for ${formatDate(occurrence.expectedDate)}? The bill itself and its other dates are unaffected.`)) {
      return;
    }
    await window.electronAPI.recurringBills.dismissOccurrence(occurrence.billId, occurrence.expectedDate);
    if (currentMonth) await loadBillOccurrences(currentMonth);
    await loadUrgentBillOccurrences();
  }

  function addRealTransactionForIncome(occurrence: IncomeProjectionOccurrence) {
    setEditing(null);
    setPrefill({
      date: occurrence.expectedDate,
      description: occurrence.label,
      accountId: incomeProjections.find((p) => p.id === occurrence.projectionId)?.accountId ?? null,
      amount: occurrence.expectedAmount,
    });
    setShowForm(true);
  }

  async function handleDelete(id: string) {
    if (!confirm('Delete this transaction?')) return;
    await window.electronAPI.transactions.delete(id);
    await load();
    if (currentMonth) await loadBalances(currentMonth);
  }

  async function handleMemoBlur(tx: Transaction, value: string) {
    const trimmed = value.trim();
    if (trimmed === (tx.memo ?? '')) return;
    await window.electronAPI.transactions.update(tx.id, { memo: trimmed || null });
    await load();
  }

  const accountName = (id: string | null) => {
    if (!id) return '—';
    return accounts.find((a) => a.id === id)?.friendlyName ?? '—';
  };

  function renderReconciledCell(tx: Transaction) {
    const through = reconciledThrough(tx.date, reconciliations);
    if (!through) {
      return <span className="pill pill-unreconciled">Not yet</span>;
    }
    return formatDate(through);
  }

  function matchesFilters(tx: Transaction): boolean {
    if (filters.description && !tx.description.toLowerCase().includes(filters.description.toLowerCase())) {
      return false;
    }
    if (filters.accountId && tx.accountId !== filters.accountId) return false;
    if (filters.memo && !(tx.memo ?? '').toLowerCase().includes(filters.memo.toLowerCase())) return false;
    if (filters.dateFrom && tx.date < filters.dateFrom) return false;
    if (filters.dateTo && tx.date > filters.dateTo) return false;
    if (filters.amountMin.trim() !== '' && !isNaN(parseFloat(filters.amountMin)) && tx.amount < parseFloat(filters.amountMin)) {
      return false;
    }
    if (filters.amountMax.trim() !== '' && !isNaN(parseFloat(filters.amountMax)) && tx.amount > parseFloat(filters.amountMax)) {
      return false;
    }
    return true;
  }

  const hasActiveFilters = Object.values(filters).some((v) => v.trim() !== '');

  function clearFilters() {
    setFilters(EMPTY_FILTERS);
  }

  function updateFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((f) => ({ ...f, [key]: value }));
  }

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  }

  function sortIndicator(key: SortKey) {
    if (sortKey !== key) return null;
    return <span style={{ marginLeft: 4 }}>{sortDir === 'asc' ? '▲' : '▼'}</span>;
  }

  // Month view: the running balance is computed against the FULL month sequence so it stays
  // correct, then filters only narrow which of those already-correct rows are displayed.
  const monthTransactions = useMemo(() => {
    if (!currentMonth) return [];
    return transactions
      .filter((tx) => monthKey(tx.date) === currentMonth)
      .sort((a, b) => (a.date === b.date ? a.createdAt.localeCompare(b.createdAt) : a.date < b.date ? -1 : 1));
  }, [transactions, currentMonth]);

  // A "reconciled" bill occurrence already has its real transaction showing in
  // monthTransactions -- showing a virtual row for it too would duplicate the line item. Only
  // occurrences still waiting on a real transaction become virtual rows. Income occurrences have
  // no such concept (no link from a real transaction back to a specific projection), so every
  // one returned is shown.
  const virtualBillOccurrences = useMemo(
    () => billOccurrences.filter((o) => o.status !== 'reconciled'),
    [billOccurrences]
  );

  const mergedRows = useMemo(() => {
    const real: LedgerRow[] = monthTransactions.map((tx) => ({ kind: 'real', tx }));
    const virtualBills: LedgerRow[] = virtualBillOccurrences.map((occurrence) => ({ kind: 'virtualBill', occurrence }));
    const virtualIncome: LedgerRow[] = incomeOccurrences.map((occurrence) => ({ kind: 'virtualIncome', occurrence }));
    const dateOf = (row: LedgerRow) =>
      row.kind === 'real' ? row.tx.date : row.occurrence.expectedDate;
    return [...real, ...virtualBills, ...virtualIncome].sort((a, b) => {
      const dateA = dateOf(a);
      const dateB = dateOf(b);
      if (dateA !== dateB) return dateA < dateB ? -1 : 1;
      // Real rows sort ahead of a virtual row landing on the same date.
      return a.kind === 'real' ? -1 : b.kind === 'real' ? 1 : 0;
    });
  }, [monthTransactions, virtualBillOccurrences, incomeOccurrences]);

  const ledgerRows = useMemo(() => {
    // Only real transactions ever move `running` -- it's the authoritative real balance, and a
    // real row's displayed balance must never be affected by virtual rows' presence (a real row
    // always reflects `running` alone). `projectedRunning` is a second, separate accumulator:
    // it tracks what the balance would be if every occurrence shown so far actually happens, so
    // consecutive virtual rows correctly chain off each other (and off the real balance) instead
    // of each one independently showing bom.balance + just its own amount. It resets to `running`
    // on every real row, since a real transaction posting supersedes whatever was projected
    // before it.
    let running = bom?.balance ?? 0;
    let projectedRunning = running;
    return mergedRows.map((row) => {
      if (row.kind === 'real') {
        running += row.tx.amount;
        projectedRunning = running;
        return { ...row, balance: running };
      }
      projectedRunning += row.occurrence.expectedAmount;
      return { ...row, balance: projectedRunning };
    });
  }, [mergedRows, bom]);

  const netCashFlow = bom && eom ? eom.balance - bom.balance : monthTransactions.reduce((s, t) => s + t.amount, 0);

  // For the current month or any future month, blend the real net cash flow above with what's
  // still only pencilled in (unreconciled bill occurrences + income projections) so the user can
  // see where the month is headed, not just what's posted so far. null for past months, where
  // there's nothing left to project -- netCashFlow alone is already the complete picture.
  const isCurrentOrFutureMonth = currentMonth !== null && currentMonth >= monthKey(todayIso());
  const projectedNetCashFlow = isCurrentOrFutureMonth
    ? netCashFlow +
      virtualBillOccurrences.reduce((s, o) => s + o.expectedAmount, 0) +
      incomeOccurrences.reduce((s, o) => s + o.expectedAmount, 0)
    : null;

  // The real "End of month" balance never moves for a future month with no real transactions
  // yet -- that's correct (it's real, not projected), but shown alone it looks like the ledger
  // isn't tracking the bills/income listed above it. This is the same end point the last row's
  // own Balance column already lands on (ledgerRows chains virtual rows together via
  // projectedRunning), surfaced next to "End of month" too so the two don't visually disagree.
  const projectedEomBalance = ledgerRows.length > 0 ? ledgerRows[ledgerRows.length - 1].balance : null;

  // Cumulative spending (expenses only, income excluded) for each day of the currently-viewed
  // month, for the burn-up chart below the ledger. `actual` only ever grows on days with a real
  // transaction; `projected` also folds in still-outstanding bill occurrences, so a future month
  // (or the rest of the current one) shows where spending is headed even before it posts.
  const spendingSeries = useMemo<SpendPoint[]>(() => {
    if (!currentMonth) return [];
    const first = firstDayOfMonth(currentMonth);
    const last = lastDayOfMonth(currentMonth);
    const totalDays = daysBetween(first, last) + 1;
    let actual = 0;
    let projected = 0;
    const points: SpendPoint[] = [];
    for (let i = 0; i < totalDays; i++) {
      const dateIso = addDaysIso(first, i);
      const realSpend = monthTransactions
        .filter((t) => t.date === dateIso && t.amount < 0)
        .reduce((s, t) => s - t.amount, 0);
      const virtualSpend = virtualBillOccurrences
        .filter((o) => o.expectedDate === dateIso)
        .reduce((s, o) => s - o.expectedAmount, 0);
      actual += realSpend;
      projected += realSpend + virtualSpend;
      points.push({ day: i + 1, actual, projected });
    }
    return points;
  }, [currentMonth, monthTransactions, virtualBillOccurrences]);

  const todaySpendDay =
    currentMonth && monthKey(todayIso()) === currentMonth ? daysBetween(firstDayOfMonth(currentMonth), todayIso()) + 1 : null;

  function goToMonth(delta: number) {
    if (!currentMonth) return;
    setCurrentMonth(shiftMonthKey(currentMonth, delta));
  }

  // All-transactions view: flat, filtered, sorted, and paginated across every transaction.
  const allFiltered = useMemo(
    () => transactions.filter(matchesFilters),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transactions, filters]
  );

  const allSorted = useMemo(() => {
    const rows = allFiltered.map((tx) => ({ tx, accountLabel: accountName(tx.accountId) }));
    rows.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'date') cmp = a.tx.date < b.tx.date ? -1 : a.tx.date > b.tx.date ? 1 : 0;
      else if (sortKey === 'account') cmp = a.accountLabel.localeCompare(b.accountLabel);
      else if (sortKey === 'amount') cmp = a.tx.amount - b.tx.amount;
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return rows.map((r) => r.tx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allFiltered, sortKey, sortDir, accounts]);

  const totalPages = Math.max(1, Math.ceil(allSorted.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedTransactions = useMemo(
    () => allSorted.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [allSorted, currentPage, pageSize]
  );

  const newTransactionDate =
    currentMonth && currentMonth !== monthKey(todayIso()) ? firstDayOfMonth(currentMonth) : todayIso();

  const hasAnchor = Boolean(bom?.anchor);

  const thisCalendarMonthKey = monthKey(todayIso());
  const netThisCalendarMonth = transactions
    .filter((tx) => monthKey(tx.date) === thisCalendarMonthKey)
    .reduce((sum, tx) => sum + tx.amount, 0);
  const netAllTime = transactions.reduce((sum, tx) => sum + tx.amount, 0);
  const totalObligated = obligations.reduce((sum, o) => sum + Math.max(o.remaining, 0), 0);
  const currentBalanceOwed =
    helocSettings?.originalAmount != null && overallSpendable?.anchor
      ? helocSettings.originalAmount - overallSpendable.balance
      : null;

  function openAdd() {
    setEditing(null);
    setPrefill(null);
    setShowForm(true);
  }

  // ---- The phone's list: one slim row per transaction, details and actions in a sheet ----
  function txRowModel(tx: Transaction, opts: { balance?: number; showDate: boolean }): LedgerItemModel {
    const account = accountName(tx.accountId);
    const note = (tx.memo ?? '').trim();
    return {
      key: tx.id,
      day: opts.showDate ? undefined : dayHeading(tx.date),
      title: account === '—' ? tx.description : account,
      subtitle: [opts.showDate ? formatDate(tx.date) : '', note].filter(Boolean).join(' · '),
      amount: tx.amount,
      balance: opts.balance,
      tone: 'real',
      reconciled: reconciledThrough(tx.date, reconciliations) !== null,
      onOpen: () => setSheetTarget({ kind: 'real', tx, balance: opts.balance }),
    };
  }

  const ledgerItems: LedgerItemModel[] = (isMobile ? ledgerRows : []).map((row) => {
    if (row.kind === 'real') return txRowModel(row.tx, { balance: row.balance, showDate: false });
    if (row.kind === 'virtualBill') {
      const o = row.occurrence;
      return {
        key: `vb-${o.billId}-${o.expectedDate}`,
        day: dayHeading(o.expectedDate),
        title: o.billLabel,
        subtitle: dueStatusText(o.expectedDate, o.status === 'overdue'),
        amount: o.expectedAmount,
        balance: row.balance,
        tone: 'bill',
        onOpen: () => setSheetTarget({ kind: 'virtualBill', occurrence: o, balance: row.balance }),
      };
    }
    const o = row.occurrence;
    return {
      key: `vi-${o.projectionId}-${o.expectedDate}`,
      day: dayHeading(o.expectedDate),
      title: o.label,
      subtitle: dueStatusText(o.expectedDate, false),
      amount: o.expectedAmount,
      balance: row.balance,
      tone: 'income',
      onOpen: () => setSheetTarget({ kind: 'virtualIncome', occurrence: o, balance: row.balance }),
    };
  });

  function sheetModel(target: SheetTarget): SheetModel {
    const close = () => setSheetTarget(null);
    if (target.kind === 'real') {
      const { tx, balance } = target;
      const through = reconciledThrough(tx.date, reconciliations);
      const account = accountName(tx.accountId);
      const lines: SheetModel['lines'] = [];
      if (tx.description && tx.description !== account && account !== '—') {
        lines.push({ label: 'Description', value: tx.description });
      }
      if (tx.memo) lines.push({ label: 'Note', value: tx.memo });
      if (balance != null) lines.push({ label: 'Balance after', value: formatCurrency(balance) });
      lines.push({
        label: 'Reconciled',
        value: through ? `Through ${formatDate(through)}` : <span className="pill pill-unreconciled">Not yet</span>,
      });
      return {
        title: account === '—' ? tx.description : account,
        caption: formatDate(tx.date),
        amount: tx.amount,
        tone: 'real',
        lines,
        actions: [
          {
            label: 'Delete',
            kind: 'danger',
            onClick: () => {
              close();
              void handleDelete(tx.id);
            },
          },
          {
            label: 'Edit',
            kind: 'primary',
            onClick: () => {
              close();
              setEditing(tx);
              setPrefill(null);
              setShowForm(true);
            },
          },
        ],
      };
    }
    if (target.kind === 'virtualBill') {
      const o = target.occurrence;
      const bill = recurringBills.find((b) => b.id === o.billId);
      return {
        title: o.billLabel,
        caption: `${dueStatusText(o.expectedDate, o.status === 'overdue')} · pencilled in`,
        amount: o.expectedAmount,
        tone: 'bill',
        lines: [
          { label: 'Expected', value: formatDate(o.expectedDate) },
          ...(bill?.accountId && accountName(bill.accountId) !== o.billLabel
            ? [{ label: 'Account', value: accountName(bill.accountId) }]
            : []),
          { label: 'Balance if it happens', value: formatCurrency(target.balance) },
        ],
        actions: [
          {
            label: 'Dismiss',
            kind: 'plain',
            onClick: () => {
              close();
              void dismissBillOccurrence(o);
            },
          },
          {
            label: 'Add real transaction',
            kind: 'primary',
            onClick: () => {
              close();
              addRealTransactionForBill(o);
            },
          },
        ],
      };
    }
    const o = target.occurrence;
    const projection = incomeProjections.find((p) => p.id === o.projectionId);
    return {
      title: o.label,
      caption: `${dueStatusText(o.expectedDate, false)} · pencilled in`,
      amount: o.expectedAmount,
      tone: 'income',
      lines: [
        { label: 'Expected', value: formatDate(o.expectedDate) },
        ...(projection?.accountId && accountName(projection.accountId) !== o.label
          ? [{ label: 'Account', value: accountName(projection.accountId) }]
          : []),
        { label: 'Balance if it happens', value: formatCurrency(target.balance) },
      ],
      actions: [
        {
          label: 'Add real transaction',
          kind: 'primary',
          onClick: () => {
            close();
            addRealTransactionForIncome(o);
          },
        },
      ],
    };
  }

  function renderMemoInput(tx: Transaction) {
    return (
      <input
        className="memo-input"
        defaultValue={tx.memo ?? ''}
        onBlur={(e) => handleMemoBlur(tx, e.target.value)}
        placeholder="Add a note…"
        style={MEMO_INPUT_STYLE}
        onFocus={(e) => (e.target.style.border = '1px solid var(--color-primary-action-hover)')}
      />
    );
  }

  return (
    <div>
      {!loading && (
        <>
          <div className="card marquee">
            <div className="label">HELOC Spendable Balance</div>
            <div className={overallSpendable && overallSpendable.balance < 0 ? 'value amount-negative' : 'value'}>
              {overallSpendable ? formatCurrency(overallSpendable.balance) : '—'}
            </div>
            {overallSpendable?.anchor ? (
              <div className="sub">
                Starting from {formatCurrency(overallSpendable.anchor.balance)} on{' '}
                {formatDate(overallSpendable.anchor.asOfDate)} · {formatCurrency(overallSpendable.netSinceAnchor)} net
                since
              </div>
            ) : (
              <div className="sub">
                No starting balance set yet. <Link to="/settings">Set one in Settings</Link>.
              </div>
            )}
            {totalObligated > 0 && overallSpendable && (
              <div className="marquee-secondary">
                <div className="label">Truly Available</div>
                <div
                  className={
                    overallSpendable.balance - totalObligated < 0 ? 'secondary-value amount-negative' : 'secondary-value'
                  }
                >
                  {formatCurrency(overallSpendable.balance - totalObligated)}
                </div>
                <div className="sub">
                  {formatCurrency(totalObligated)} obligated ·{' '}
                  <Link to="/projections?tab=balloon">View obligations</Link>
                </div>
              </div>
            )}
          </div>

          {urgentBillOccurrences.length > 0 && (
            <div
              className="card urgent-card"
              style={{
                marginTop: 20,
                borderColor: 'var(--color-accent-red)',
                borderWidth: 2,
                background: 'rgba(220, 38, 38, 0.12)',
              }}
            >
              <h2 style={{ fontSize: 15, marginTop: 0, color: 'var(--color-accent-red)' }}>
                ⚠ Action Needed
              </h2>
              <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
                {urgentBillOccurrences
                  .slice()
                  .sort((a, b) => (a.expectedDate < b.expectedDate ? -1 : 1))
                  .map((o) => (
                    <li key={`${o.billId}-${o.expectedDate}`} style={{ marginBottom: 4 }}>
                      <strong>{o.billLabel}</strong> — {formatCurrency(o.expectedAmount)} (
                      <strong style={{ textTransform: 'uppercase' }}>
                        {dueStatusText(o.expectedDate, o.status === 'overdue')}
                      </strong>
                      ) <span className="urgent-dash">—</span>{' '}
                      <span className="urgent-actions">
                        <button className="btn-link" onClick={() => addRealTransactionForBill(o)}>
                          + Add real transaction
                        </button>{' '}
                        <button className="btn-link" onClick={() => dismissBillOccurrence(o)}>
                          Dismiss
                        </button>
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          )}

          <div className="stat-row stat-strip" style={{ marginTop: 20, marginBottom: 20 }}>
            <div className="card">
              <div className="stat-label">Net Flow — {monthLabel(thisCalendarMonthKey)}</div>
              <div className={`stat-value ${netThisCalendarMonth >= 0 ? 'amount-positive' : 'amount-negative'}`}>
                {formatCurrency(netThisCalendarMonth)}
              </div>
            </div>
            <div className="card">
              <div className="stat-label">Tracked Transactions</div>
              <div className="stat-value">{transactions.length}</div>
            </div>
            <div className="card">
              <div className="stat-label">Accounts</div>
              <div className="stat-value">{accounts.length}</div>
            </div>
            <div className="card">
              <div className="stat-label">All-Time Net Cash Flow</div>
              <div className={`stat-value ${netAllTime >= 0 ? 'amount-positive' : 'amount-negative'}`}>
                {formatCurrency(netAllTime)}
              </div>
            </div>
            {currentBalanceOwed != null && (
              <div className="card">
                <div className="stat-label">Current Balance Owed</div>
                <div className={`stat-value ${currentBalanceOwed < 0 ? 'amount-negative' : ''}`}>
                  {formatCurrency(currentBalanceOwed)}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      <div
        className="tx-toolbar"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          borderBottom: '1px solid var(--color-primary-action-hover)',
          marginBottom: 20,
        }}
      >
        <div className="tab-bar" style={{ border: 'none', marginBottom: 0 }}>
          <button
            className={`tab-button${viewMode === 'month' ? ' active' : ''}`}
            onClick={() => setViewMode('month')}
          >
            Month View
          </button>
          <button className={`tab-button${viewMode === 'all' ? ' active' : ''}`} onClick={() => setViewMode('all')}>
            All Transactions
          </button>
        </div>
        <button
          className="btn btn-primary add-tx-btn desktop-only"
          style={{ marginBottom: 8 }}
          aria-label="Add Transaction"
          onClick={openAdd}
        >
          + Add Transaction
        </button>
      </div>

      {/* Phone only: one compact row of controls for the all-transactions list. The column headers that sort the
          desktop table are not shown on a phone, so sorting is a menu here. */}
      {viewMode === 'all' && (
        <div className="all-controls mobile-only">
          <button
            className={`btn compact${hasActiveFilters ? ' active' : ''}`}
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            Filters
            {hasActiveFilters ? ` · ${Object.values(filters).filter((v) => v.trim() !== '').length}` : ''}
            <span aria-hidden="true">{filtersOpen ? ' ▴' : ' ▾'}</span>
          </button>
          <select
            className="sort-select-compact"
            aria-label="Sort by"
            value={`${sortKey}:${sortDir}`}
            onChange={(e) => {
              const [key, dir] = e.target.value.split(':');
              setSortKey(key as SortKey);
              setSortDir(dir as SortDir);
            }}
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <button className="btn btn-primary compact add-icon" aria-label="Add Transaction" onClick={openAdd}>
            +
          </button>
        </div>
      )}

      {viewMode === 'all' && (
        <div className={`filter-bar${filtersOpen ? '' : ' collapsed'}`}>
          <div className="filter-field">
            <label>Description</label>
            <input
              value={filters.description}
              onChange={(e) => updateFilter('description', e.target.value)}
              placeholder="Search description…"
            />
          </div>
          <div className="filter-field">
            <label>Account</label>
            <select value={filters.accountId} onChange={(e) => updateFilter('accountId', e.target.value)}>
              <option value="">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.friendlyName}
                </option>
              ))}
            </select>
          </div>
          <div className="filter-field">
            <label>Memo</label>
            <input
              value={filters.memo}
              onChange={(e) => updateFilter('memo', e.target.value)}
              placeholder="Search memo…"
            />
          </div>
          <div className="filter-field">
            <label>Date Range</label>
            <div className="filter-range">
              <input
                type="date"
                value={filters.dateFrom}
                onChange={(e) => updateFilter('dateFrom', e.target.value)}
              />
              <span>–</span>
              <input type="date" value={filters.dateTo} onChange={(e) => updateFilter('dateTo', e.target.value)} />
            </div>
          </div>
          <div className="filter-field">
            <label>Amount Range</label>
            <div className="filter-range">
              <input
                type="number"
                step="0.01"
                placeholder="Min"
                value={filters.amountMin}
                onChange={(e) => updateFilter('amountMin', e.target.value)}
              />
              <span>–</span>
              <input
                type="number"
                step="0.01"
                placeholder="Max"
                value={filters.amountMax}
                onChange={(e) => updateFilter('amountMax', e.target.value)}
              />
            </div>
          </div>
          {hasActiveFilters && (
            <button className="btn-link" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="empty-state">Loading…</div>
      ) : viewMode === 'month' ? (
        !currentMonth ? (
          <div className="empty-state">Loading…</div>
        ) : (
          <>
          <div className="card" style={{ padding: 0 }}>
            <div className="ledger-nav ledger-nav-top">
              <button className="btn" onClick={() => goToMonth(-1)} aria-label="Previous month">
                ‹ <span className="nav-word">Prev</span>
              </button>
              <div className="ledger-nav-title">
                <div className="ledger-month-label" style={{ fontWeight: 600, fontSize: 16 }}>
                  {monthLabel(currentMonth)}
                </div>
                {/* Phone only: the month navigator is a sheet, opened from here. */}
                <button className="month-jump mobile-only" onClick={() => setMonthSheetOpen(!monthSheetOpen)}>
                  {monthLabel(currentMonth)} <span aria-hidden="true">▾</span>
                </button>
                {!balancesLoading && isCurrentOrFutureMonth && projectedNetCashFlow !== null ? (
                  <div className={projectedNetCashFlow >= 0 ? 'amount-positive' : 'amount-negative'} style={{ fontSize: 13 }}>
                    Projected: {formatCurrency(projectedNetCashFlow)}
                  </div>
                ) : (
                  !balancesLoading &&
                  !isCurrentOrFutureMonth && (
                    <div className={netCashFlow >= 0 ? 'amount-positive' : 'amount-negative'} style={{ fontSize: 13 }}>
                      Net cash flow: {formatCurrency(netCashFlow)}
                    </div>
                  )
                )}
              </div>
              <button className="btn" onClick={() => goToMonth(1)} aria-label="Next month">
                <span className="nav-word">Next</span> ›
              </button>
              <button className="btn btn-primary compact add-icon mobile-only" aria-label="Add Transaction" onClick={openAdd}>
                +
              </button>
            </div>

            {!hasAnchor ? (
              <div className="anchor-required">
                <div className="anchor-required-title">No starting balance set</div>
                <p>
                  Your {transactions.length} transaction{transactions.length === 1 ? '' : 's'} are safe and untouched
                  — this ledger just needs a starting balance to compute beginning/ending balances and running
                  totals from.
                </p>
                <Link to="/settings" className="btn btn-primary">
                  Set starting balance in Settings
                </Link>
              </div>
            ) : isMobile ? (
              <MobileLedgerList
                items={ledgerItems}
                empty="No transactions this month."
                before={<Marker label="Beginning of month" value={bom ? formatCurrency(bom.balance) : null} negative={!!bom && bom.balance < 0} />}
                after={
                  isCurrentOrFutureMonth ? (
                    <Marker
                      label="End of month"
                      value={projectedEomBalance !== null ? `Projected ${formatCurrency(projectedEomBalance)}` : null}
                      negative={projectedEomBalance !== null && projectedEomBalance < 0}
                    />
                  ) : (
                    <Marker label="End of month" value={eom ? formatCurrency(eom.balance) : null} negative={!!eom && eom.balance < 0} />
                  )
                }
              />
            ) : (
              <table className="data-table ledger">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Account</th>
                    <th>Memo</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                    <th style={{ textAlign: 'right' }}>Balance</th>
                    <th>Reconciled</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="ledger-marker">
                    <td colSpan={4}>Beginning of month</td>
                    <td style={{ textAlign: 'right' }} className={bom && bom.balance < 0 ? 'amount-negative' : undefined}>
                      {bom && formatCurrency(bom.balance)}
                    </td>
                    <td></td>
                    <td></td>
                  </tr>

                  {ledgerRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="empty-state">
                        No transactions this month.
                      </td>
                    </tr>
                  ) : (
                    ledgerRows.map((row) => {
                      if (row.kind === 'virtualBill') {
                        const { occurrence, balance } = row;
                        const overdue = occurrence.status === 'overdue';
                        return (
                          <tr
                            key={`virtual-bill-${occurrence.billId}-${occurrence.expectedDate}`}
                            className="ledger-row-projected-expense"
                          >
                            <td>{formatDate(occurrence.expectedDate)}</td>
                            <td>
                              {accountName(recurringBills.find((b) => b.id === occurrence.billId)?.accountId ?? null)}
                            </td>
                            <td>
                              {occurrence.billLabel} ({dueStatusText(occurrence.expectedDate, overdue)})
                            </td>
                            <td style={{ textAlign: 'right' }} className="amount-negative">
                              {formatCurrency(occurrence.expectedAmount)}
                            </td>
                            <td style={{ textAlign: 'right' }} className={balance < 0 ? 'amount-negative' : undefined}>
                              {formatCurrency(balance)}
                            </td>
                            <td>—</td>
                            <td>
                              <div className="ledger-actions">
                                <button className="btn-link" onClick={() => addRealTransactionForBill(occurrence)}>
                                  + Add real transaction
                                </button>
                                <button className="btn-link" onClick={() => dismissBillOccurrence(occurrence)}>
                                  Dismiss
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      }

                      if (row.kind === 'virtualIncome') {
                        const { occurrence, balance } = row;
                        return (
                          <tr
                            key={`virtual-income-${occurrence.projectionId}-${occurrence.expectedDate}`}
                            className="ledger-row-projected-income"
                          >
                            <td>{formatDate(occurrence.expectedDate)}</td>
                            <td>
                              {accountName(
                                incomeProjections.find((p) => p.id === occurrence.projectionId)?.accountId ?? null
                              )}
                            </td>
                            <td>
                              {occurrence.label} ({dueStatusText(occurrence.expectedDate, false)})
                            </td>
                            <td style={{ textAlign: 'right' }} className="amount-positive-bright">
                              {formatCurrency(occurrence.expectedAmount)}
                            </td>
                            <td style={{ textAlign: 'right' }} className={balance < 0 ? 'amount-negative' : 'amount-positive-bright'}>
                              {formatCurrency(balance)}
                            </td>
                            <td>—</td>
                            <td>
                              <div className="ledger-actions">
                                <button className="btn-link" onClick={() => addRealTransactionForIncome(occurrence)}>
                                  + Add real transaction
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      }

                      const { tx, balance } = row;
                      return (
                        <tr key={tx.id}>
                          <td>{formatDate(tx.date)}</td>
                          <td>{accountName(tx.accountId)}</td>
                          <td>{renderMemoInput(tx)}</td>
                          <td
                            style={{ textAlign: 'right' }}
                            className={tx.amount >= 0 ? 'amount-positive' : 'amount-negative'}
                          >
                            {formatCurrency(tx.amount)}
                          </td>
                          <td style={{ textAlign: 'right' }} className={balance < 0 ? 'amount-negative' : undefined}>
                            {formatCurrency(balance)}
                          </td>
                          <td>{renderReconciledCell(tx)}</td>
                          <td>
                            <div className="ledger-actions">
                              <button
                                className="btn-link"
                                onClick={() => {
                                  setEditing(tx);
                                  setPrefill(null);
                                  setShowForm(true);
                                }}
                              >
                                Edit
                              </button>
                              <button className="btn-link btn-link-danger" onClick={() => handleDelete(tx.id)}>
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}

                  <tr className="ledger-marker">
                    <td colSpan={4}>End of month</td>
                    {isCurrentOrFutureMonth ? (
                      <td
                        style={{ textAlign: 'right' }}
                        className={projectedEomBalance !== null && projectedEomBalance < 0 ? 'amount-negative' : undefined}
                      >
                        {projectedEomBalance !== null && `Projected: ${formatCurrency(projectedEomBalance)}`}
                      </td>
                    ) : (
                      <td style={{ textAlign: 'right' }} className={eom && eom.balance < 0 ? 'amount-negative' : undefined}>
                        {eom && formatCurrency(eom.balance)}
                      </td>
                    )}
                    <td></td>
                    <td></td>
                  </tr>
                </tbody>
              </table>
            )}

            <div className="ledger-nav ledger-nav-bottom">
              {!balancesLoading && isCurrentOrFutureMonth && projectedNetCashFlow !== null ? (
                <div className={projectedNetCashFlow >= 0 ? 'amount-positive' : 'amount-negative'}>
                  Projected (incl. upcoming bills/income): {formatCurrency(projectedNetCashFlow)}
                </div>
              ) : (
                !balancesLoading &&
                !isCurrentOrFutureMonth && (
                  <div className={netCashFlow >= 0 ? 'amount-positive' : 'amount-negative'}>
                    Net cash flow: {formatCurrency(netCashFlow)}
                  </div>
                )
              )}
            </div>
          </div>

          {hasAnchor && spendingSeries.length > 0 && (
            <div className="card" style={{ padding: 0, marginTop: 16 }}>
              <div style={{ padding: '16px 16px 0' }}>
                <h2 style={{ fontSize: 15, margin: 0 }}>Spending This Month</h2>
              </div>
              <div style={{ padding: '4px 16px 16px' }}>
                <SpendingBurnUpChart
                  points={spendingSeries}
                  todayDay={todaySpendDay}
                  showProjected={isCurrentOrFutureMonth}
                  compact={isMobile}
                />
              </div>
            </div>
          )}

          <div className="card ledger-end-nav" style={{ padding: 0, marginTop: 16 }}>
            <div className="ledger-nav" style={{ borderBottom: 'none' }}>
              <button className="btn" onClick={() => goToMonth(-1)}>
                ‹ Prev
              </button>
              <button className="btn" onClick={() => goToMonth(1)}>
                Next ›
              </button>
            </div>
          </div>
          </>
        )
      ) : (
        <div className="card" style={{ padding: 0 }}>
          {isMobile ? (
            <MobileLedgerList
              items={pagedTransactions.map((tx) => txRowModel(tx, { showDate: true }))}
              empty={transactions.length === 0 ? 'No transactions yet.' : 'No transactions match the current filters.'}
            />
          ) : (
          <table className="data-table tx-table">
            <thead>
              <tr>
                <th className="sortable-th" onClick={() => toggleSort('date')}>
                  Date{sortIndicator('date')}
                </th>
                <th className="sortable-th" onClick={() => toggleSort('account')}>
                  Account{sortIndicator('account')}
                </th>
                <th>Memo</th>
                <th className="sortable-th" style={{ textAlign: 'right' }} onClick={() => toggleSort('amount')}>
                  Amount{sortIndicator('amount')}
                </th>
                <th>Reconciled</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {pagedTransactions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty-state">
                    {transactions.length === 0 ? 'No transactions yet.' : 'No transactions match the current filters.'}
                  </td>
                </tr>
              ) : (
                pagedTransactions.map((tx) => (
                  <tr key={tx.id}>
                    <td>{formatDate(tx.date)}</td>
                    <td>{accountName(tx.accountId)}</td>
                    <td>{renderMemoInput(tx)}</td>
                    <td
                      style={{ textAlign: 'right' }}
                      className={tx.amount >= 0 ? 'amount-positive' : 'amount-negative'}
                    >
                      {formatCurrency(tx.amount)}
                    </td>
                    <td>{renderReconciledCell(tx)}</td>
                    <td>
                      <div className="ledger-actions">
                        <button
                          className="btn-link"
                          onClick={() => {
                            setEditing(tx);
                            setShowForm(true);
                          }}
                        >
                          Edit
                        </button>
                        <button className="btn-link btn-link-danger" onClick={() => handleDelete(tx.id)}>
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          )}

          <div className="pagination-bar">
            <div>
              {allSorted.length} transaction{allSorted.length === 1 ? '' : 's'}
            </div>
            <div className="pagination-controls">
              <label style={{ fontSize: 12, color: 'var(--color-accent-blue)', display: 'flex', alignItems: 'center', gap: 6 }}>
                Show
                <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
                  {PAGE_SIZE_OPTIONS.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
                per page
              </label>
              <button className="btn" disabled={currentPage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                ‹ Prev
              </button>
              <span>
                Page {currentPage} of {totalPages}
              </span>
              <button
                className="btn"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next ›
              </button>
            </div>
          </div>
        </div>
      )}

      {isMobile && sheetTarget && <TransactionSheet model={sheetModel(sheetTarget)} onClose={() => setSheetTarget(null)} />}

      {showForm && (
        <TransactionForm
          transaction={editing ?? undefined}
          accounts={accounts}
          obligations={obligations}
          recurringBills={recurringBills}
          defaultDate={editing ? undefined : prefill?.date ?? newTransactionDate}
          defaultValues={
            prefill
              ? {
                  description: prefill.description,
                  accountId: prefill.accountId,
                  amount: prefill.amount,
                  recurringBillId: prefill.recurringBillId,
                }
              : undefined
          }
          onSave={handleSave}
          onCancel={() => {
            setShowForm(false);
            setEditing(null);
            setPrefill(null);
          }}
        />
      )}
    </div>
  );
}
