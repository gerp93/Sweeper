import { Fragment, ReactNode } from 'react';
import { formatCurrency } from '../utils/format';

/*
 * The phone's transaction list. A desktop ledger is a wide table; on a phone each transaction is one slim row, like a
 * bank app: who, an optional note and the amount, with the running balance under it. Nothing in a row is a control
 * except the row itself. Tapping it opens a sheet (TransactionSheet) with the details and the actions (Edit, Delete,
 * Add real transaction, Dismiss), so the list stays a list instead of being chopped up by buttons and text boxes.
 *
 * These components only draw. Transactions.tsx builds the models from its own state and decides what each tap does.
 */

export type RowTone = 'real' | 'bill' | 'income';

export interface LedgerItemModel {
  key: string;
  /** The "Wed, Dec 2" heading the row sits under. Rows with the same value are grouped; omit for an ungrouped list. */
  day?: string;
  title: string;
  /** One quiet line under the title: a note, or what is expected. */
  subtitle?: string;
  amount: number;
  /** Running balance after this row. Left out where there is none (the all-transactions list). */
  balance?: number | null;
  tone: RowTone;
  reconciled?: boolean;
  onOpen: () => void;
}

function amountClass(amount: number, tone: RowTone): string {
  if (tone === 'income') return 'amount-positive-bright';
  return amount >= 0 ? 'amount-positive' : 'amount-negative';
}

function Item({ item }: { item: LedgerItemModel }) {
  return (
    <button type="button" className={`tx-item ${item.tone}`} onClick={item.onOpen}>
      <span className="tx-main">
        <span className="tx-title">{item.title}</span>
        <span className="tx-sub">
          {item.reconciled && (
            <span className="tx-check" title="Reconciled" aria-label="Reconciled">
              ✓{' '}
            </span>
          )}
          {item.subtitle}
        </span>
      </span>
      <span className="tx-side">
        <span className={`tx-amount ${amountClass(item.amount, item.tone)}`}>{formatCurrency(item.amount)}</span>
        {item.balance != null && (
          <span className={`tx-bal${item.balance < 0 ? ' amount-negative' : ''}`}>{formatCurrency(item.balance)}</span>
        )}
      </span>
    </button>
  );
}

export function Marker({ label, value, negative }: { label: string; value: string | null; negative?: boolean }) {
  return (
    <div className="tx-marker">
      <span>{label}</span>
      {value != null && <span className={negative ? 'amount-negative' : undefined}>{value}</span>}
    </div>
  );
}

export function MobileLedgerList({
  items,
  empty,
  before,
  after,
}: {
  items: LedgerItemModel[];
  empty: string;
  /** A slim bar above the rows (Beginning of month). */
  before?: ReactNode;
  after?: ReactNode;
}) {
  let lastDay: string | undefined;
  return (
    <div className="tx-list">
      {before}
      {items.length === 0 && <div className="empty-state">{empty}</div>}
      {items.map((item) => {
        const heading = item.day && item.day !== lastDay ? item.day : null;
        lastDay = item.day;
        return (
          <Fragment key={item.key}>
            {heading && <div className="tx-day">{heading}</div>}
            <Item item={item} />
          </Fragment>
        );
      })}
      {after}
    </div>
  );
}

export interface SheetModel {
  title: string;
  /** A line under the title (the date). */
  caption?: string;
  amount: number;
  tone: RowTone;
  lines: { label: string; value: ReactNode }[];
  actions: { label: string; kind: 'primary' | 'danger' | 'plain'; onClick: () => void }[];
}

/** The details and actions for one tapped row, as a bottom sheet. */
export function TransactionSheet({ model, onClose }: { model: SheetModel; onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal sheet-detail" role="dialog" aria-label={model.title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <div className="sheet-head-main">
            <div className="sheet-title">{model.title}</div>
            {model.caption && <div className="sheet-caption">{model.caption}</div>}
          </div>
          <div className={`sheet-amount ${amountClass(model.amount, model.tone)}`}>{formatCurrency(model.amount)}</div>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <dl className="sheet-lines">
          {model.lines.map((line) => (
            <div className="sheet-line" key={line.label}>
              <dt>{line.label}</dt>
              <dd>{line.value}</dd>
            </div>
          ))}
        </dl>
        <div className="modal-actions">
          {model.actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className={`btn${action.kind === 'primary' ? ' btn-primary' : action.kind === 'danger' ? ' btn-danger' : ''}`}
              onClick={action.onClick}
            >
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
