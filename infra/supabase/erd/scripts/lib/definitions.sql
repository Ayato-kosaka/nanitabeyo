-- #2357 アプリの表の定義を、PostgreSQL のカタログから 1 つの JSON で読む。
--
-- 【設計】schema.prisma には CHECK・部分索引・排他制約が残らないため、migration を適用した DB から読む。
-- search_path を空にし、参照先と型の名前に必ずスキーマ名が付く形で出力する（時点の比較で差が出ないようにする）。
SET search_path = '';
WITH app_tables AS (
  SELECT c.oid, n.nspname AS schema_name, c.relname AS table_name
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'v', 'p', 'm')
    AND NOT c.relispartition
    AND n.nspname !~ '^pg_'
    -- Supabase が管理するスキーマと、拡張機能の表は対象外とする
    AND n.nspname NOT IN ('information_schema', 'extensions', 'auth', 'storage', 'realtime', 'vault')
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype = 'e'
    )
)
SELECT pg_catalog.json_build_object(
  'tables', (
    SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
      'id', t.schema_name || '.' || t.table_name,
      'columns', (
        SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
          'id', a.attname,
          'type', pg_catalog.format_type(a.atttypid, a.atttypmod),
          'required', a.attnotnull,
          'default', pg_catalog.pg_get_expr(d.adbin, d.adrelid)
        ) ORDER BY a.attnum)
        FROM pg_catalog.pg_attribute a
        LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
      ),
      'constraints', (
        SELECT COALESCE(pg_catalog.json_agg(pg_catalog.json_build_object(
          'kind', k.contype,
          'definition', pg_catalog.pg_get_constraintdef(k.oid),
          'columns', (
            SELECT pg_catalog.array_agg(a.attname ORDER BY u.position)
            FROM pg_catalog.unnest(k.conkey) WITH ORDINALITY u(attnum, position)
            JOIN pg_catalog.pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.attnum
          ),
          'references', (
            SELECT rn.nspname || '.' || r.relname
            FROM pg_catalog.pg_class r
            JOIN pg_catalog.pg_namespace rn ON rn.oid = r.relnamespace
            WHERE r.oid = k.confrelid
          )
        ) ORDER BY k.contype, k.conname), '[]')
        FROM pg_catalog.pg_constraint k
        WHERE k.conrelid = t.oid AND k.contype IN ('p', 'u', 'f', 'c', 'x')
      ),
      'indexes', (
        SELECT COALESCE(pg_catalog.json_agg(pg_catalog.json_build_object(
          'name', ic.relname,
          'unique', i.indisunique,
          'partial', i.indpred IS NOT NULL,
          -- 式の索引では列名が NULL になる。1 列の一意の判定には使わない
          'columns', (
            SELECT pg_catalog.array_agg(a.attname ORDER BY u.position)
            FROM pg_catalog.unnest(i.indkey::pg_catalog.int2[]) WITH ORDINALITY u(attnum, position)
            LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = u.attnum
          ),
          'definition', pg_catalog.pg_get_indexdef(i.indexrelid)
        ) ORDER BY ic.relname), '[]')
        FROM pg_catalog.pg_index i
        JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
        -- 制約から自動で作られる索引は、制約として出力済み
        WHERE i.indrelid = t.oid
          AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conindid = i.indexrelid AND k.contype IN ('p', 'u', 'x'))
      )
    ) ORDER BY t.schema_name, t.table_name)
    FROM app_tables t
  ),
  'enums', (
    SELECT COALESCE(pg_catalog.json_object_agg(
      n.nspname || '.' || t.typname,
      (SELECT pg_catalog.array_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid)
    ), '{}')
    FROM pg_catalog.pg_type t
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typtype = 'e' AND n.nspname NOT IN ('extensions', 'auth', 'storage', 'realtime', 'vault')
  )
);
