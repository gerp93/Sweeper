import { useEffect } from 'react';

/**
 * On a phone, mobile.css turns every `.data-table` row into a small card and shows each cell's column name in front
 * of its value (`td::before { content: attr(data-label) }`). A stylesheet cannot read the header text itself, so
 * this copies it onto the cells as a `data-label`.
 *
 * Doing it in one place, from the table's own header, means every table (including ones nested in a table row, and
 * any added later) gets its labels with nothing per page to remember, and the labels can never drift from the
 * headers. A header with no text (the checkbox and the Edit/Delete columns) gives its cells no label. A cell that
 * spans several columns (a "Beginning of month" marker, an expanded detail row) is left alone.
 */
export function labelTableCells(root: ParentNode): void {
  for (const table of Array.from(root.querySelectorAll<HTMLTableElement>('table.data-table'))) {
    const headerRow = table.tHead?.rows[0];
    if (!headerRow) continue;
    const labels: string[] = [];
    for (const th of Array.from(headerRow.cells)) {
      const text = (th.textContent ?? '').trim();
      for (let i = 0; i < Math.max(1, th.colSpan); i++) labels.push(text);
    }
    for (const body of Array.from(table.tBodies)) {
      for (const row of Array.from(body.rows)) {
        let column = 0;
        for (const cell of Array.from(row.cells)) {
          const label = cell.colSpan > 1 ? '' : (labels[column] ?? '');
          if (label) {
            if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
          } else if (cell.hasAttribute('data-label')) {
            cell.removeAttribute('data-label');
          }
          column += Math.max(1, cell.colSpan);
        }
      }
    }
  }
}

/** Keeps `labelTableCells` applied to everything under `root` as pages render and re-render. */
export function useTableCellLabels(root: () => HTMLElement | null): void {
  useEffect(() => {
    const element = root();
    if (!element) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        labelTableCells(element);
      });
    };
    labelTableCells(element);
    // childList only: typing in a memo box changes no structure, so it costs nothing here.
    const observer = new MutationObserver(schedule);
    observer.observe(element, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
