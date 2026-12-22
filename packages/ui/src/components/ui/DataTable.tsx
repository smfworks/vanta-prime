import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface DataColumn<Row> {
  id: string;
  header: string;
  cell: (row: Row) => ReactNode;
  /** A width class. Columns without one share the remaining space. */
  width?: string;
  /** Leaves the column out on narrow screens. Show its value in the detail view too. */
  wideOnly?: boolean;
}

/**
 * A table whose rows can be opened. Up/Down or J/K move between rows, Home and
 * End jump to the ends, and Enter or Space opens the focused row. Text wraps
 * instead of widening the page.
 */
export function DataTable<Row>({
  label,
  columns,
  rows,
  rowKey,
  selectedKey = null,
  onSelect,
  compact = false,
  loading = false,
  empty,
}: {
  label: string;
  columns: ReadonlyArray<DataColumn<Row>>;
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  selectedKey?: string | null;
  onSelect: (row: Row) => void;
  compact?: boolean;
  loading?: boolean;
  /** Shown instead of the table when there are no rows. */
  empty: ReactNode;
}) {
  const body = useRef<HTMLTableSectionElement | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  if (rows.length === 0) {
    if (!loading) return <>{empty}</>;
    return (
      <div role="status" aria-label={`Loading ${label}`} className="space-y-2 p-4">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="vp-pulse h-9 rounded-md bg-vp-elevated" />
        ))}
      </div>
    );
  }

  const keys = rows.map(rowKey);
  // One row is in the tab order, so Tab does not stop at every event.
  const tabStop = [focusedKey, selectedKey].find((key) => key && keys.includes(key)) ?? keys[0];

  function onKeyDown(event: KeyboardEvent<HTMLTableRowElement>, row: Row, index: number): void {
    // Leave keys alone when they are meant for a control inside the row.
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      j: index + 1,
      ArrowUp: index - 1,
      k: index - 1,
      Home: 0,
      End: rows.length - 1,
    };
    const next = moves[event.key];
    if (next !== undefined) {
      event.preventDefault();
      (body.current?.rows[Math.max(0, Math.min(rows.length - 1, next))] as HTMLElement).focus();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(row);
    }
  }

  const pad = compact ? "px-3 py-1.5" : "px-3 py-3";
  return (
    <table
      role="grid"
      aria-label={label}
      aria-busy={loading}
      className="w-full table-fixed border-collapse text-left text-sm"
    >
      <thead>
        <tr>
          {columns.map((column) => (
            <th
              key={column.id}
              scope="col"
              className={`sticky top-0 z-[1] border-b border-vp-border bg-vp-surface px-3 py-2 text-xs font-medium text-vp-muted ${column.width ?? ""} ${column.wideOnly ? "hidden md:table-cell" : ""}`}
            >
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody ref={body}>
        {rows.map((row, index) => {
          const key = keys[index]!;
          return (
            <tr
              key={key}
              data-row={key}
              aria-selected={key === selectedKey}
              tabIndex={key === tabStop ? 0 : -1}
              onFocus={() => setFocusedKey(key)}
              onKeyDown={(event) => onKeyDown(event, row, index)}
              onClick={() => onSelect(row)}
              className={`cursor-pointer scroll-mt-9 border-b border-vp-border/60 align-top focus-visible:outline-offset-[-2px] ${
                key === selectedKey ? "bg-vp-elevated" : "hover:bg-vp-elevated/60"
              }`}
            >
              {columns.map((column) => (
                <td
                  key={column.id}
                  className={`min-w-0 [overflow-wrap:anywhere] ${pad} ${column.wideOnly ? "hidden md:table-cell" : ""}`}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
