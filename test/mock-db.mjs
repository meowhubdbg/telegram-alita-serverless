// Generic in-memory stand-in for sdk/db: schema DSL + query builder subset
// used by lib/md.js (insert/upsert/returning, select/where/orderBy/limit,
// update, delete, $count, eq/and/desc, sql increments).

function column(name) {
  const col = { columnName: name, isPk: false };
  col.primaryKey = () => { col.isPk = true; return col; };
  for (const m of ['notNull', 'unique', 'default']) col[m] = () => col;
  return col;
}

export const integer = column;
export const text = column;
export const boolean = column;
export const json = column;
export const real = column;

export function table(name, cols) {
  const t = { tableName: name, columns: cols };
  for (const [key, col] of Object.entries(cols)) {
    col.key = key;
    t[key] = col;
  }
  t.pkKey = Object.keys(cols).find((k) => cols[k].isPk);
  return t;
}

export function sql(strings, ...values) {
  return { __sql: true, strings, values };
}

export function eq(col, value) {
  return { __cond: 'eq', key: col.key, value };
}

export function and(...conds) {
  return { __cond: 'and', conds };
}

export function desc(col) {
  return { __order: 'desc', key: col.key };
}
export function asc(col) {
  return { __order: 'asc', key: col.key };
}

export function matches(row, cond) {
  if (!cond) return true;
  if (cond.__cond === 'eq') return row[cond.key] === cond.value;
  if (cond.__cond === 'and') return cond.conds.every((c) => matches(row, c));
  return true;
}

// Apply a set-object to a row; sql`${col} + n` becomes an increment.
export function applySet(row, set) {
  for (const [key, value] of Object.entries(set)) {
    if (value && value.__sql) {
      // sql`${col} + 10` — the 10 is literal text; sql`${col} + ${n}` — interpolated.
      const literal = value.strings.join(' ').match(/\+\s*(\d+)/);
      const delta =
        typeof value.values[1] === 'number'
          ? value.values[1]
          : literal
            ? parseInt(literal[1], 10)
            : 1;
      row[key] = (row[key] ?? 0) + delta;
    } else {
      row[key] = value;
    }
  }
  return row;
}
