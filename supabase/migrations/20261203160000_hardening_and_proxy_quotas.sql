-- =============================================================================
-- Cinelog — Hardening & Distributed Proxy Rate-Limit / Quota Migration
--   1. Clamp `public.watch_logs.sources_mask` to valid 5-bit mask (0..31).
--   2. Harden `sources_mask` JSON validation in `public.apply_import_plan(jsonb)`
--      and `public.upsert_watch_logs(jsonb)` so PostgreSQL never evaluates an
--      unsafe integer cast on out-of-range or non-numeric strings.
--   3. Add `private.proxy_rate_limits` table and `service_role`-only RPC
--      `public.consume_proxy_rate_limit(text, integer, integer, integer)` for
--      persistent rate limiting & TMDB cache/API quotas across Edge isolates.
-- =============================================================================

-- 1. Clamp any stray high bits and tighten CHECK constraint on sources_mask (0..31)
update public.watch_logs
set sources_mask = (sources_mask & 31)::smallint
where sources_mask < 0 or sources_mask > 31;

alter table public.watch_logs
  drop constraint if exists watch_logs_sources_mask_check,
  add constraint watch_logs_sources_mask_check
    check (sources_mask between 0 and 31);

-- 2. Harden sources_mask validation in public.apply_import_plan(jsonb)
create or replace function public.apply_import_plan(p_plan jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  v_inserts  jsonb;
  v_updates  jsonb;
  v_deletes  jsonb;
  v_deleted  integer := 0;
  v_updated  integer := 0;
  v_inserted integer := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_plan is null or pg_catalog.jsonb_typeof(p_plan) <> 'object' then
    raise exception 'p_plan must be a JSON object' using errcode = '22023';
  end if;

  v_inserts := coalesce(p_plan -> 'inserts', '[]'::jsonb);
  v_updates := coalesce(p_plan -> 'updates', '[]'::jsonb);
  v_deletes := coalesce(p_plan -> 'deletes', '[]'::jsonb);

  if pg_catalog.jsonb_typeof(v_inserts) <> 'array'
     or pg_catalog.jsonb_typeof(v_updates) <> 'array'
     or pg_catalog.jsonb_typeof(v_deletes) <> 'array' then
    raise exception 'Plan fields inserts, updates, deletes must be JSON arrays'
      using errcode = '22023';
  end if;

  if pg_catalog.jsonb_array_length(v_inserts) > 500
     or pg_catalog.jsonb_array_length(v_updates) > 500
     or pg_catalog.jsonb_array_length(v_deletes) > 500 then
    raise exception 'Plan batch too large (max 500 items per array)'
      using errcode = '22023';
  end if;

  -- Serialize concurrent mutations and quota enforcement per user
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('watch_logs_quota:' || v_uid::text, 0)
  );

  -- Phase 1: DELETEs
  if pg_catalog.jsonb_array_length(v_deletes) > 0 then
    if exists (
      select 1
      from pg_catalog.jsonb_array_elements(v_deletes) as elem
      where pg_catalog.jsonb_typeof(elem) not in ('string', 'number')
         or (elem #>> '{}') !~ '^[0-9]+$'
    ) then
      raise exception 'Each delete item must be a valid numeric watch_logs id'
        using errcode = '22023';
    end if;

    delete from public.watch_logs w
    where w.user_id = v_uid
      and w.id in (
        select (elem #>> '{}')::bigint
        from pg_catalog.jsonb_array_elements(v_deletes) as elem
      );

    get diagnostics v_deleted = row_count;
  end if;

  -- Phase 2: UPDATEs
  if pg_catalog.jsonb_array_length(v_updates) > 0 then
    if exists (
      select 1
      from pg_catalog.jsonb_array_elements(v_updates) as elem
      where pg_catalog.jsonb_typeof(elem) <> 'object'
         or nullif(pg_catalog.btrim(elem ->> 'id'), '') is null
         or pg_catalog.btrim(elem ->> 'id') !~ '^[0-9]+$'
         or (
           elem ? 'import_key'
           and nullif(pg_catalog.btrim(elem ->> 'import_key'), '') is not null
           and char_length(pg_catalog.btrim(elem ->> 'import_key')) > 300
         )
         or (
           elem ? 'sources_mask'
           and nullif(pg_catalog.btrim(elem ->> 'sources_mask'), '') is not null
           and case
             when pg_catalog.btrim(elem ->> 'sources_mask') ~ '^[0-9]{1,2}$' then
               (pg_catalog.btrim(elem ->> 'sources_mask'))::integer not between 0 and 31
             else true
           end
         )
    ) then
      raise exception 'Each update item must be a valid object with numeric id'
        using errcode = '22023';
    end if;

    -- Clear import_key_hash first for rows whose canonical key is being reassigned
    update public.watch_logs w
    set import_key_hash = null
    where w.user_id = v_uid
      and w.import_key_hash is not null
      and w.id in (
        select pg_catalog.btrim(elem ->> 'id')::bigint
        from pg_catalog.jsonb_array_elements(v_updates) as elem
        where elem ? 'import_key'
      );

    with parsed as (
      select
        elem.ord,
        pg_catalog.btrim(elem.val ->> 'id')::bigint as id,
        nullif(pg_catalog.btrim(elem.val ->> 'movie_id'), '')::uuid as movie_id,
        nullif(pg_catalog.btrim(elem.val ->> 'watched_date'), '')::date as watched_date,
        (elem.val ? 'watched_time_min') as has_watched_time_min,
        nullif(pg_catalog.btrim(elem.val ->> 'watched_time_min'), '')::smallint as watched_time_min,
        (elem.val ? 'rating_x2') as has_rating_x2,
        nullif(pg_catalog.btrim(elem.val ->> 'rating_x2'), '')::smallint as rating_x2,
        nullif(pg_catalog.btrim(elem.val ->> 'is_rewatch'), '')::boolean as is_rewatch,
        nullif(pg_catalog.btrim(elem.val ->> 'source'), '')::public.watch_source as source,
        nullif(pg_catalog.btrim(elem.val ->> 'sources_mask'), '')::smallint as sources_mask,
        (elem.val ? 'runtime_override_minutes') as has_runtime_override,
        nullif(pg_catalog.btrim(elem.val ->> 'runtime_override_minutes'), '')::smallint as runtime_override_minutes,
        (elem.val ? 'import_key') as has_import_key,
        case
          when nullif(pg_catalog.btrim(elem.val ->> 'import_key'), '') is not null then
            private.hash_import_key(pg_catalog.btrim(elem.val ->> 'import_key'))
          else null::bigint
        end as import_key_hash
      from pg_catalog.jsonb_array_elements(v_updates) with ordinality as elem(val, ord)
    ),
    deduped as (
      select distinct on (id)
        id,
        movie_id,
        watched_date,
        has_watched_time_min,
        watched_time_min,
        has_rating_x2,
        rating_x2,
        is_rewatch,
        source,
        sources_mask,
        has_runtime_override,
        runtime_override_minutes,
        has_import_key,
        import_key_hash
      from parsed
      order by id, ord desc
    )
    update public.watch_logs w
    set
      movie_id = coalesce(u.movie_id, w.movie_id),
      watched_date = coalesce(u.watched_date, w.watched_date),
      watched_time_min = case when u.has_watched_time_min then u.watched_time_min else w.watched_time_min end,
      rating_x2 = case when u.has_rating_x2 then u.rating_x2 else w.rating_x2 end,
      is_rewatch = coalesce(u.is_rewatch, w.is_rewatch),
      source = coalesce(u.source, w.source),
      sources_mask = (
        w.sources_mask
        | private.source_to_mask(w.source)
        | coalesce(u.sources_mask, 0::smallint)
        | private.source_to_mask(coalesce(u.source, w.source))
      )::smallint,
      runtime_override_minutes = case when u.has_runtime_override then u.runtime_override_minutes else w.runtime_override_minutes end,
      import_key_hash = case when u.has_import_key then u.import_key_hash else w.import_key_hash end
    from deduped u
    where w.user_id = v_uid
      and w.id = u.id;

    get diagnostics v_updated = row_count;
  end if;

  -- Phase 3: INSERTs (with ON CONFLICT merge via sources_mask | and coalesce)
  if pg_catalog.jsonb_array_length(v_inserts) > 0 then
    if exists (
      select 1
      from pg_catalog.jsonb_array_elements(v_inserts) as elem
      where pg_catalog.jsonb_typeof(elem) <> 'object'
         or nullif(pg_catalog.btrim(elem ->> 'movie_id'), '') is null
         or nullif(pg_catalog.btrim(elem ->> 'watched_date'), '') is null
         or (
           nullif(pg_catalog.btrim(elem ->> 'import_key'), '') is not null
           and char_length(pg_catalog.btrim(elem ->> 'import_key')) > 300
         )
         or (
           elem ? 'sources_mask'
           and nullif(pg_catalog.btrim(elem ->> 'sources_mask'), '') is not null
           and case
             when pg_catalog.btrim(elem ->> 'sources_mask') ~ '^[0-9]{1,2}$' then
               (pg_catalog.btrim(elem ->> 'sources_mask'))::integer not between 0 and 31
             else true
           end
         )
    ) then
      raise exception 'Each insert item must be a valid object with movie_id and watched_date'
        using errcode = '22023';
    end if;

    with parsed as (
      select
        elem.ord,
        pg_catalog.btrim(elem.val ->> 'movie_id')::uuid as movie_id,
        pg_catalog.btrim(elem.val ->> 'watched_date')::date as watched_date,
        nullif(pg_catalog.btrim(elem.val ->> 'watched_time_min'), '')::smallint as watched_time_min,
        nullif(pg_catalog.btrim(elem.val ->> 'rating_x2'), '')::smallint as rating_x2,
        coalesce(nullif(pg_catalog.btrim(elem.val ->> 'is_rewatch'), '')::boolean, false) as is_rewatch,
        coalesce(
          nullif(pg_catalog.btrim(elem.val ->> 'source'), '')::public.watch_source,
          'csv_letterboxd'::public.watch_source
        ) as source,
        (
          coalesce(nullif(pg_catalog.btrim(elem.val ->> 'sources_mask'), '')::smallint, 0::smallint)
          | private.source_to_mask(
              coalesce(
                nullif(pg_catalog.btrim(elem.val ->> 'source'), '')::public.watch_source,
                'csv_letterboxd'::public.watch_source
              )
            )
        )::smallint as sources_mask,
        nullif(pg_catalog.btrim(elem.val ->> 'runtime_override_minutes'), '')::smallint as runtime_override_minutes,
        case
          when nullif(pg_catalog.btrim(elem.val ->> 'import_key'), '') is not null then
            private.hash_import_key(pg_catalog.btrim(elem.val ->> 'import_key'))
          else null::bigint
        end as import_key_hash
      from pg_catalog.jsonb_array_elements(v_inserts) with ordinality as elem(val, ord)
    ),
    keyed_deduped as (
      select distinct on (import_key_hash)
        movie_id,
        watched_date,
        watched_time_min,
        rating_x2,
        is_rewatch,
        source,
        pg_catalog.bit_or(sources_mask) over (partition by import_key_hash)::smallint as sources_mask,
        runtime_override_minutes,
        import_key_hash
      from parsed
      where import_key_hash is not null
      order by import_key_hash, ord desc
    ),
    unkeyed as (
      select
        movie_id,
        watched_date,
        watched_time_min,
        rating_x2,
        is_rewatch,
        source,
        sources_mask,
        runtime_override_minutes,
        import_key_hash
      from parsed
      where import_key_hash is null
    ),
    ready as (
      select * from keyed_deduped
      union all
      select * from unkeyed
    )
    insert into public.watch_logs (
      user_id,
      movie_id,
      watched_date,
      watched_time_min,
      rating_x2,
      is_rewatch,
      source,
      sources_mask,
      runtime_override_minutes,
      import_key_hash
    )
    select
      v_uid,
      movie_id,
      watched_date,
      watched_time_min,
      rating_x2,
      is_rewatch,
      source,
      sources_mask,
      runtime_override_minutes,
      import_key_hash
    from ready
    on conflict (user_id, import_key_hash) where import_key_hash is not null
    do update set
      movie_id                 = excluded.movie_id,
      watched_date             = excluded.watched_date,
      watched_time_min         = coalesce(public.watch_logs.watched_time_min, excluded.watched_time_min),
      rating_x2                = coalesce(public.watch_logs.rating_x2, excluded.rating_x2),
      is_rewatch               = (public.watch_logs.is_rewatch or excluded.is_rewatch),
      sources_mask             = (
        public.watch_logs.sources_mask
        | excluded.sources_mask
        | private.source_to_mask(public.watch_logs.source)
        | private.source_to_mask(excluded.source)
      )::smallint,
      runtime_override_minutes = coalesce(public.watch_logs.runtime_override_minutes, excluded.runtime_override_minutes);

    get diagnostics v_inserted = row_count;
  end if;

  return pg_catalog.jsonb_build_object(
    'inserted', v_inserted,
    'updated', v_updated,
    'deleted', v_deleted
  );
end;
$$;

revoke all on function public.apply_import_plan(jsonb) from public, anon;
grant execute on function public.apply_import_plan(jsonb) to authenticated, service_role;

-- 3. Harden sources_mask validation in public.upsert_watch_logs(jsonb)
create or replace function public.upsert_watch_logs(p_rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  v_len      integer;
  v_affected integer := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_rows is null or pg_catalog.jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array' using errcode = '22023';
  end if;

  v_len := pg_catalog.jsonb_array_length(p_rows);
  if v_len = 0 then
    return 0;
  end if;
  if v_len > 250 then
    raise exception 'Batch too large (max 250 rows per call)' using errcode = '22023';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_rows) as elem
    where pg_catalog.jsonb_typeof(elem) <> 'object'
       or nullif(pg_catalog.btrim(elem ->> 'import_key'), '') is null
       or char_length(elem ->> 'import_key') > 300
       or (
         elem ? 'sources_mask'
         and nullif(pg_catalog.btrim(elem ->> 'sources_mask'), '') is not null
         and case
           when pg_catalog.btrim(elem ->> 'sources_mask') ~ '^[0-9]{1,2}$' then
             (pg_catalog.btrim(elem ->> 'sources_mask'))::integer not between 0 and 31
           else true
         end
       )
  ) then
    raise exception 'Each row must be an object with a non-empty import_key (1..300 chars)'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('watch_logs_quota:' || v_uid::text, 0)
  );

  with parsed as (
    select
      elem.ord,
      (elem.val ->> 'movie_id')::uuid as movie_id,
      (elem.val ->> 'watched_date')::date as watched_date,
      nullif(pg_catalog.btrim(elem.val ->> 'watched_time_min'), '')::smallint as watched_time_min,
      nullif(pg_catalog.btrim(elem.val ->> 'rating_x2'), '')::smallint as rating_x2,
      coalesce(nullif(pg_catalog.btrim(elem.val ->> 'is_rewatch'), '')::boolean, false) as is_rewatch,
      coalesce(
        nullif(pg_catalog.btrim(elem.val ->> 'source'), '')::public.watch_source,
        'csv_letterboxd'::public.watch_source
      ) as source,
      (
        coalesce(nullif(pg_catalog.btrim(elem.val ->> 'sources_mask'), '')::smallint, 0::smallint)
        | private.source_to_mask(
            coalesce(
              nullif(pg_catalog.btrim(elem.val ->> 'source'), '')::public.watch_source,
              'csv_letterboxd'::public.watch_source
            )
          )
      )::smallint as sources_mask,
      nullif(pg_catalog.btrim(elem.val ->> 'runtime_override_minutes'), '')::smallint as runtime_override_minutes,
      private.hash_import_key(elem.val ->> 'import_key') as import_key_hash
    from pg_catalog.jsonb_array_elements(p_rows) with ordinality as elem(val, ord)
  ),
  deduped as (
    select distinct on (import_key_hash)
      movie_id,
      watched_date,
      watched_time_min,
      rating_x2,
      is_rewatch,
      source,
      pg_catalog.bit_or(sources_mask) over (partition by import_key_hash)::smallint as sources_mask,
      runtime_override_minutes,
      import_key_hash
    from parsed
    order by import_key_hash, ord desc
  )
  insert into public.watch_logs (
    user_id,
    movie_id,
    watched_date,
    watched_time_min,
    rating_x2,
    is_rewatch,
    source,
    sources_mask,
    runtime_override_minutes,
    import_key_hash
  )
  select
    v_uid,
    movie_id,
    watched_date,
    watched_time_min,
    rating_x2,
    is_rewatch,
    source,
    sources_mask,
    runtime_override_minutes,
    import_key_hash
  from deduped
  on conflict (user_id, import_key_hash) where import_key_hash is not null
  do update set
    movie_id                 = excluded.movie_id,
    watched_date             = excluded.watched_date,
    watched_time_min         = excluded.watched_time_min,
    rating_x2                = excluded.rating_x2,
    is_rewatch               = excluded.is_rewatch,
    source                   = excluded.source,
    sources_mask             = (
      public.watch_logs.sources_mask
      | excluded.sources_mask
      | private.source_to_mask(public.watch_logs.source)
      | private.source_to_mask(excluded.source)
    )::smallint,
    runtime_override_minutes = excluded.runtime_override_minutes;

  get diagnostics v_affected = row_count;
  return v_affected;
end;
$$;

revoke all on function public.upsert_watch_logs(jsonb) from public, anon;
grant execute on function public.upsert_watch_logs(jsonb) to authenticated, service_role;

-- 4. Persistent distributed rate-limit & quota store for tmdb-proxy (service_role only)
create table if not exists private.proxy_rate_limits (
  bucket_key    text primary key,
  window_start  timestamptz not null default now(),
  request_count integer not null default 0 check (request_count >= 0)
);

create index if not exists proxy_rate_limits_window_start_idx
  on private.proxy_rate_limits (window_start);

alter table private.proxy_rate_limits enable row level security;
revoke all on table private.proxy_rate_limits from public, anon, authenticated;
grant all on table private.proxy_rate_limits to service_role;

create or replace function public.consume_proxy_rate_limit(
  p_bucket_key text,
  p_limit integer,
  p_window_seconds integer,
  p_cost integer default 1
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now   timestamptz := clock_timestamp();
  v_start timestamptz;
  v_count integer;
begin
  if p_bucket_key is null or pg_catalog.btrim(p_bucket_key) = '' or char_length(p_bucket_key) > 256 then
    raise exception 'Invalid bucket key' using errcode = '22023';
  end if;

  if p_limit is null or p_limit <= 0 or p_window_seconds is null or p_window_seconds <= 0 or p_cost is null or p_cost <= 0 then
    raise exception 'Rate limit parameters must be positive integers' using errcode = '22023';
  end if;

  if pg_catalog.random() < 0.01 then
    delete from private.proxy_rate_limits
    where window_start < v_now - interval '48 hours';
  end if;

  insert into private.proxy_rate_limits (bucket_key, window_start, request_count)
  values (p_bucket_key, v_now, 0)
  on conflict (bucket_key) do nothing;

  select window_start, request_count
  into v_start, v_count
  from private.proxy_rate_limits
  where bucket_key = p_bucket_key
  for update;

  if v_start + pg_catalog.make_interval(secs => p_window_seconds) <= v_now then
    if p_cost <= p_limit then
      update private.proxy_rate_limits
      set window_start = v_now,
          request_count = p_cost
      where bucket_key = p_bucket_key;
      return true;
    end if;
    return false;
  end if;

  if v_count + p_cost <= p_limit then
    update private.proxy_rate_limits
    set request_count = v_count + p_cost
    where bucket_key = p_bucket_key;
    return true;
  end if;

  return false;
end;
$$;

revoke all on function public.consume_proxy_rate_limit(text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_proxy_rate_limit(text, integer, integer, integer) to service_role;
