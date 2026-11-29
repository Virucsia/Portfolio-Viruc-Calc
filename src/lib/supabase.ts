import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

type Row = Record<string, unknown>;

function createMockSupabaseClient(): SupabaseClient {
  console.warn(
    '[AI Studio] Supabase environment variables not configured — using in-memory mock client.'
  );

  const tables = new Map<string, Row[]>();
  let nextId = 1;

  const getTable = (name: string): Row[] => {
    let rows = tables.get(name);
    if (!rows) {
      rows = [];
      tables.set(name, rows);
    }
    return rows;
  };

  class MockQueryBuilder implements PromiseLike<{ data: unknown; error: null }> {
    private tableName: string;
    private op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
    private payload: Row | Row[] | null = null;
    private filters: Array<(row: Row) => boolean> = [];
    private sortCol: string | null = null;
    private sortAsc = true;
    private maxRows: number | null = null;
    private expectSingle = false;

    constructor(tableName: string) {
      this.tableName = tableName;
    }

    select(_columns?: string) {
      return this;
    }

    insert(values: Row | Row[]) {
      this.op = 'insert';
      this.payload = values;
      return this;
    }

    update(values: Row) {
      this.op = 'update';
      this.payload = values;
      return this;
    }

    upsert(values: Row | Row[], _options?: unknown) {
      this.op = 'upsert';
      this.payload = values;
      return this;
    }

    delete() {
      this.op = 'delete';
      return this;
    }

    eq(col: string, val: unknown) {
      this.filters.push((row) => row[col] === val);
      return this;
    }

    in(col: string, vals: unknown[]) {
      const set = new Set(vals);
      this.filters.push((row) => set.has(row[col]));
      return this;
    }

    lt(col: string, val: unknown) {
      this.filters.push((row) => {
        const rv = row[col];
        if (rv == null || val == null) return false;
        return String(rv) < String(val);
      });
      return this;
    }

    or(expr: string) {
      if (expr.includes('is_pinned.is.null') && expr.includes('is_pinned.eq.false')) {
        this.filters.push((row) => row.is_pinned == null || row.is_pinned === false);
      }
      return this;
    }

    order(col: string, opts?: { ascending?: boolean }) {
      this.sortCol = col;
      this.sortAsc = opts?.ascending ?? true;
      return this;
    }

    limit(count: number) {
      this.maxRows = count;
      return this;
    }

    single() {
      this.expectSingle = true;
      return this;
    }

    maybeSingle() {
      this.expectSingle = true;
      return this;
    }

    private execute(): { data: unknown; error: null } {
      const rows = getTable(this.tableName);
      const matches = (row: Row) => this.filters.every((fn) => fn(row));

      if (this.op === 'insert') {
        const items = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}];
        const inserted = items.map((item) => {
          const row: Row = {
            id: item.id ?? nextId++,
            created_at: item.created_at ?? new Date().toISOString(),
            ...item,
          };
          rows.push(row);
          return row;
        });
        return {
          data: this.expectSingle ? inserted[0] ?? null : inserted,
          error: null,
        };
      }

      if (this.op === 'upsert') {
        const items = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}];
        const result: Row[] = [];
        for (const item of items) {
          const existingIdx = rows.findIndex((r) => {
            if (item.endpoint && r.endpoint === item.endpoint) return true;
            if (
              item.message_id != null &&
              r.message_id === item.message_id &&
              ((item.client_id && r.client_id === item.client_id) ||
                (item.reader && r.reader === item.reader))
            ) {
              return true;
            }
            return item.id != null && r.id === item.id;
          });
          if (existingIdx >= 0) {
            rows[existingIdx] = { ...rows[existingIdx], ...item };
            result.push(rows[existingIdx]);
          } else {
            const row: Row = {
              id: item.id ?? nextId++,
              created_at: item.created_at ?? new Date().toISOString(),
              ...item,
            };
            rows.push(row);
            result.push(row);
          }
        }
        return {
          data: this.expectSingle ? result[0] ?? null : result,
          error: null,
        };
      }

      if (this.op === 'update') {
        const updated: Row[] = [];
        for (let i = 0; i < rows.length; i++) {
          if (matches(rows[i])) {
            rows[i] = { ...rows[i], ...(this.payload as Row) };
            updated.push(rows[i]);
          }
        }
        return {
          data: this.expectSingle ? updated[0] ?? null : updated,
          error: null,
        };
      }

      if (this.op === 'delete') {
        const remaining: Row[] = [];
        const deleted: Row[] = [];
        for (const row of rows) {
          if (matches(row)) {
            deleted.push(row);
          } else {
            remaining.push(row);
          }
        }
        tables.set(this.tableName, remaining);
        return {
          data: this.expectSingle ? deleted[0] ?? null : deleted,
          error: null,
        };
      }

      let selected = rows.filter(matches);
      if (this.sortCol) {
        const col = this.sortCol;
        const dir = this.sortAsc ? 1 : -1;
        selected = [...selected].sort((a, b) => {
          const av = a[col];
          const bv = b[col];
          if (av === bv) return 0;
          if (av == null) return -1 * dir;
          if (bv == null) return 1 * dir;
          return av < bv ? -1 * dir : 1 * dir;
        });
      }
      if (this.maxRows !== null) {
        selected = selected.slice(0, this.maxRows);
      }
      return {
        data: this.expectSingle ? selected[0] ?? null : selected,
        error: null,
      };
    }

    then<TResult1 = { data: unknown; error: null }, TResult2 = never>(
      onfulfilled?: ((value: { data: unknown; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
    ): Promise<TResult1 | TResult2> {
      return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
    }
  }

  const createMockChannel = () => {
    const channelObj = {
      on: () => channelObj,
      subscribe: (cb?: (status: string) => void) => {
        if (cb) {
          queueMicrotask(() => cb('SUBSCRIBED'));
        }
        return channelObj;
      },
      track: async () => 'ok',
      untrack: async () => 'ok',
      presenceState: () => ({}),
    };
    return channelObj;
  };

  return {
    from: (tableName: string) => new MockQueryBuilder(tableName),
    channel: () => createMockChannel(),
    removeChannel: async () => 'ok',
  } as unknown as SupabaseClient;
}

export const supabase: SupabaseClient =
  supabaseUrl && supabasePublishableKey
    ? createClient(supabaseUrl, supabasePublishableKey)
    : createMockSupabaseClient();
