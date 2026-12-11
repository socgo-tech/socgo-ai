import { Pool, types, type QueryResult } from 'pg';
import { config } from '../config.js';

// Giữ nguyên định dạng chuỗi ISO cho cột thời gian để tương thích hoàn toàn với các kiểu TypeScript
types.setTypeParser(1184, (val: string) => new Date(val).toISOString()); // timestamptz
types.setTypeParser(1114, (val: string) => new Date(val + 'Z').toISOString()); // timestamp
types.setTypeParser(1082, (val: string) => val); // date

const IDENT_RE = /^[a-z_][a-z0-9_]*$/i;

function quoteIdent(name: string): string {
  const trimmed = name.trim();
  if (!IDENT_RE.test(trimmed)) {
    throw new Error(`Tên định danh SQL không hợp lệ: "${name}"`);
  }
  return `"${trimmed}"`;
}

function parseSelectColumns(columns?: string): string {
  if (!columns || columns.trim() === '*') return '*';
  return columns
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => (c === '*' ? '*' : quoteIdent(c)))
    .join(', ');
}

let poolInstance: Pool | null = null;

export function getPool(): Pool {
  if (!poolInstance) {
    if (!config.databaseUrl) {
      throw new Error('Thiếu biến môi trường DATABASE_URL để kết nối PostgreSQL.');
    }
    poolInstance = new Pool({
      connectionString: config.databaseUrl,
      max: 15,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }
  return poolInstance;
}

// Cache danh sách cột kiểu json/jsonb theo bảng để tự động JSON.stringify khi ghi
const jsonColumnCache = new Map<string, Set<string>>();

async function getJsonColumns(table: string): Promise<Set<string>> {
  const cached = jsonColumnCache.get(table);
  if (cached) return cached;
  const res = await getPool().query<{ column_name: string }>(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = $1
       AND data_type IN ('json', 'jsonb')`,
    [table]
  );
  const set = new Set(res.rows.map((r) => r.column_name));
  jsonColumnCache.set(table, set);
  return set;
}

export function clearSchemaCache() {
  jsonColumnCache.clear();
}

export interface PgError {
  message: string;
  code?: string;
  details?: string;
}

export interface PgResponse<T = any> {
  data: T | null;
  error: PgError | null;
  count?: number | null;
}

type OpMode = 'select' | 'insert' | 'update' | 'upsert' | 'delete';

interface FilterClause {
  type: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'is' | 'in' | 'not';
  column: string;
  value: unknown;
  notOp?: string;
}

interface OrderClause {
  column: string;
  ascending: boolean;
}

class PgQueryBuilder<T = any> implements PromiseLike<PgResponse<T>> {
  private mode: OpMode = 'select';
  private selectCols = '*';
  private returningCols: string | null = null;
  private countExact = false;
  private headOnly = false;
  private payload: Record<string, unknown> | Record<string, unknown>[] | null = null;
  private onConflictCols: string[] = [];
  private filters: FilterClause[] = [];
  private orders: OrderClause[] = [];
  private limitVal: number | null = null;
  private offsetVal: number | null = null;
  private expectSingle: 'none' | 'single' | 'maybeSingle' = 'none';

  constructor(private readonly table: string) {}

  select(columns = '*', opts?: { count?: 'exact'; head?: boolean }): this {
    if (this.mode === 'select') {
      this.selectCols = parseSelectColumns(columns);
    } else {
      this.returningCols = parseSelectColumns(columns);
    }
    if (opts?.count === 'exact') this.countExact = true;
    if (opts?.head) this.headOnly = true;
    return this;
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[]): this {
    this.mode = 'insert';
    this.payload = values;
    return this;
  }

  update(values: Record<string, unknown>): this {
    this.mode = 'update';
    this.payload = values;
    return this;
  }

  upsert(
    values: Record<string, unknown> | Record<string, unknown>[],
    opts?: { onConflict?: string }
  ): this {
    this.mode = 'upsert';
    this.payload = values;
    this.onConflictCols = (opts?.onConflict || 'id')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return this;
  }

  delete(): this {
    this.mode = 'delete';
    return this;
  }

  eq(column: string, value: unknown): this {
    this.filters.push({ type: 'eq', column, value });
    return this;
  }

  neq(column: string, value: unknown): this {
    this.filters.push({ type: 'neq', column, value });
    return this;
  }

  gt(column: string, value: unknown): this {
    this.filters.push({ type: 'gt', column, value });
    return this;
  }

  gte(column: string, value: unknown): this {
    this.filters.push({ type: 'gte', column, value });
    return this;
  }

  lt(column: string, value: unknown): this {
    this.filters.push({ type: 'lt', column, value });
    return this;
  }

  lte(column: string, value: unknown): this {
    this.filters.push({ type: 'lte', column, value });
    return this;
  }

  is(column: string, value: unknown): this {
    this.filters.push({ type: 'is', column, value });
    return this;
  }

  in(column: string, values: unknown[]): this {
    this.filters.push({ type: 'in', column, value: values });
    return this;
  }

  not(column: string, operator: string, value: unknown): this {
    this.filters.push({ type: 'not', column, value, notOp: operator });
    return this;
  }

  order(column: string, opts?: { ascending?: boolean }): this {
    this.orders.push({ column, ascending: opts?.ascending !== false });
    return this;
  }

  limit(count: number): this {
    this.limitVal = count;
    return this;
  }

  range(from: number, to: number): this {
    this.offsetVal = from;
    this.limitVal = Math.max(0, to - from + 1);
    return this;
  }

  single(): this {
    this.expectSingle = 'single';
    return this;
  }

  maybeSingle(): this {
    this.expectSingle = 'maybeSingle';
    return this;
  }

  private buildWhere(params: unknown[]): string {
    if (this.filters.length === 0) return '';
    const clauses: string[] = [];
    for (const f of this.filters) {
      const col = quoteIdent(f.column);
      if (f.type === 'eq') {
        params.push(f.value);
        clauses.push(`${col} = $${params.length}`);
      } else if (f.type === 'neq') {
        params.push(f.value);
        clauses.push(`${col} <> $${params.length}`);
      } else if (f.type === 'gt') {
        params.push(f.value);
        clauses.push(`${col} > $${params.length}`);
      } else if (f.type === 'gte') {
        params.push(f.value);
        clauses.push(`${col} >= $${params.length}`);
      } else if (f.type === 'lt') {
        params.push(f.value);
        clauses.push(`${col} < $${params.length}`);
      } else if (f.type === 'lte') {
        params.push(f.value);
        clauses.push(`${col} <= $${params.length}`);
      } else if (f.type === 'is') {
        if (f.value === null) clauses.push(`${col} IS NULL`);
        else if (f.value === true) clauses.push(`${col} IS TRUE`);
        else if (f.value === false) clauses.push(`${col} IS FALSE`);
        else {
          params.push(f.value);
          clauses.push(`${col} IS NOT DISTINCT FROM $${params.length}`);
        }
      } else if (f.type === 'in') {
        const arr = Array.isArray(f.value) ? f.value : [];
        if (arr.length === 0) {
          clauses.push('FALSE');
        } else {
          const placeholders = arr.map((v) => {
            params.push(v);
            return `$${params.length}`;
          });
          clauses.push(`${col} IN (${placeholders.join(', ')})`);
        }
      } else if (f.type === 'not') {
        if (f.notOp === 'is' && f.value === null) {
          clauses.push(`${col} IS NOT NULL`);
        } else if (f.notOp === 'eq') {
          params.push(f.value);
          clauses.push(`${col} <> $${params.length}`);
        } else if (f.notOp === 'in' && Array.isArray(f.value)) {
          if (f.value.length === 0) {
            clauses.push('TRUE');
          } else {
            const placeholders = f.value.map((v) => {
              params.push(v);
              return `$${params.length}`;
            });
            clauses.push(`${col} NOT IN (${placeholders.join(', ')})`);
          }
        } else {
          params.push(f.value);
          clauses.push(`NOT (${col} = $${params.length})`);
        }
      }
    }
    return ` WHERE ${clauses.join(' AND ')}`;
  }

  private serializeValue(col: string, val: unknown, jsonCols: Set<string>): unknown {
    if (val === undefined) return null;
    if (val === null) return null;
    if (jsonCols.has(col)) {
      return typeof val === 'string' ? val : JSON.stringify(val);
    }
    return val;
  }

  private async execute(): Promise<PgResponse<T>> {
    try {
      const tbl = `public.${quoteIdent(this.table)}`;
      const params: unknown[] = [];
      let sql = '';
      let res: QueryResult;

      if (this.mode === 'select') {
        const whereSql = this.buildWhere(params);
        if (this.headOnly && this.countExact) {
          sql = `SELECT COUNT(*)::int AS total FROM ${tbl}${whereSql}`;
          res = await getPool().query(sql, params);
          return { data: null, error: null, count: res.rows[0]?.total ?? 0 };
        }
        sql = `SELECT ${this.selectCols} FROM ${tbl}${whereSql}`;
        if (this.orders.length > 0) {
          const orderParts = this.orders.map(
            (o) => `${quoteIdent(o.column)} ${o.ascending ? 'ASC' : 'DESC'}`
          );
          sql += ` ORDER BY ${orderParts.join(', ')}`;
        }
        if (this.limitVal !== null) {
          params.push(this.limitVal);
          sql += ` LIMIT $${params.length}`;
        }
        if (this.offsetVal !== null) {
          params.push(this.offsetVal);
          sql += ` OFFSET $${params.length}`;
        }
        res = await getPool().query(sql, params);

        let totalCount: number | null = null;
        if (this.countExact) {
          const countParams: unknown[] = [];
          const countWhere = this.buildWhere(countParams);
          const cRes = await getPool().query(`SELECT COUNT(*)::int AS total FROM ${tbl}${countWhere}`, countParams);
          totalCount = cRes.rows[0]?.total ?? 0;
        }
        return this.formatResult(res.rows, totalCount);
      }

      if (this.mode === 'insert' || this.mode === 'upsert') {
        const rows = Array.isArray(this.payload) ? this.payload : this.payload ? [this.payload] : [];
        if (rows.length === 0) {
          return { data: ([] as unknown) as T, error: null };
        }
        const jsonCols = await getJsonColumns(this.table);
        // Thu thập tất cả khóa xuất hiện trong các bản ghi (bỏ giá trị undefined)
        const keySet = new Set<string>();
        for (const r of rows) {
          for (const [k, v] of Object.entries(r)) {
            if (v !== undefined) keySet.add(k);
          }
        }
        const cols = Array.from(keySet);
        const colList = cols.map(quoteIdent).join(', ');
        const valueTuples = rows.map((r) => {
          const placeholders = cols.map((c) => {
            const v = r[c];
            if (v === undefined) return 'DEFAULT';
            params.push(this.serializeValue(c, v, jsonCols));
            return `$${params.length}`;
          });
          return `(${placeholders.join(', ')})`;
        });

        sql = `INSERT INTO ${tbl} (${colList}) VALUES ${valueTuples.join(', ')}`;
        if (this.mode === 'upsert') {
          const conflictCols = this.onConflictCols.map(quoteIdent).join(', ');
          const updateCols = cols.filter((c) => !this.onConflictCols.includes(c));
          if (updateCols.length > 0) {
            const setList = updateCols.map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`).join(', ');
            sql += ` ON CONFLICT (${conflictCols}) DO UPDATE SET ${setList}`;
          } else {
            sql += ` ON CONFLICT (${conflictCols}) DO NOTHING`;
          }
        }
        if (this.returningCols) {
          sql += ` RETURNING ${this.returningCols}`;
        }
        res = await getPool().query(sql, params);
        return this.formatResult(res.rows, res.rowCount);
      }

      if (this.mode === 'update') {
        const obj = (this.payload && !Array.isArray(this.payload) ? this.payload : {}) as Record<string, unknown>;
        const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
        if (entries.length === 0) {
          return { data: null, error: null };
        }
        const jsonCols = await getJsonColumns(this.table);
        const setParts = entries.map(([col, val]) => {
          params.push(this.serializeValue(col, val, jsonCols));
          return `${quoteIdent(col)} = $${params.length}`;
        });
        const whereSql = this.buildWhere(params);
        sql = `UPDATE ${tbl} SET ${setParts.join(', ')}${whereSql}`;
        if (this.returningCols) {
          sql += ` RETURNING ${this.returningCols}`;
        }
        res = await getPool().query(sql, params);
        return this.formatResult(res.rows, res.rowCount);
      }

      if (this.mode === 'delete') {
        const whereSql = this.buildWhere(params);
        sql = `DELETE FROM ${tbl}${whereSql}`;
        if (this.returningCols) {
          sql += ` RETURNING ${this.returningCols}`;
        }
        res = await getPool().query(sql, params);
        return this.formatResult(res.rows, res.rowCount);
      }

      return { data: null, error: { message: 'Chế độ truy vấn không hợp lệ.' } };
    } catch (err: unknown) {
      const e = err as { message?: string; code?: string; detail?: string };
      return {
        data: null,
        error: {
          message: e?.message || 'Lỗi truy vấn PostgreSQL',
          code: e?.code,
          details: e?.detail,
        },
      };
    }
  }

  private formatResult(rows: unknown[], count: number | null): PgResponse<T> {
    if (this.expectSingle === 'single') {
      if (rows.length === 0) {
        return { data: null, error: { message: 'Không tìm thấy bản ghi yêu cầu.', code: 'PGRST116' } };
      }
      return { data: rows[0] as T, error: null, count };
    }
    if (this.expectSingle === 'maybeSingle') {
      return { data: (rows[0] ?? null) as T, error: null, count };
    }
    return { data: rows as T, error: null, count };
  }

  then<TResult1 = PgResponse<T>, TResult2 = never>(
    onfulfilled?: ((value: PgResponse<T>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

export const pgDb = {
  from<T = any>(table: string): PgQueryBuilder<T> {
    return new PgQueryBuilder<T>(table);
  },

  async rpc<T = any>(fnName: string, args: Record<string, unknown> = {}): Promise<PgResponse<T>> {
    try {
      const entries = Object.entries(args);
      const params: unknown[] = [];
      const argList = entries.map(([k, v]) => {
        params.push(v);
        return `${quoteIdent(k)} := $${params.length}`;
      });
      const sql = `SELECT * FROM public.${quoteIdent(fnName)}(${argList.join(', ')})`;
      const res = await getPool().query(sql, params);
      return { data: res.rows as T, error: null };
    } catch (err: unknown) {
      const e = err as { message?: string; code?: string; detail?: string };
      return {
        data: null,
        error: {
          message: e?.message || `Lỗi gọi hàm PostgreSQL ${fnName}`,
          code: e?.code,
          details: e?.detail,
        },
      };
    }
  },

  async query<T extends Record<string, unknown> = any>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return getPool().query<T>(sql, params);
  },
};

export type PgClient = typeof pgDb;
