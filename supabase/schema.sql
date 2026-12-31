-- Courtlab Cloud · raccolta RPE dagli atleti tramite link
-- Da eseguire una volta in Supabase: SQL Editor → New query → incolla tutto → Run.
-- Si può rieseguire senza problemi (crea solo ciò che manca e aggiorna le funzioni).

-- Raccolte: una per seduta, create dallo staff (utente autenticato)
create table if not exists public.rpe_surveys (
  token          text primary key check (token ~ '^[A-Za-z0-9]{10,40}$'),
  owner          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  team_name      text not null check (length(team_name) <= 120),
  team_primary   text check (length(team_primary) <= 16),
  team_secondary text check (length(team_secondary) <= 16),
  team_logo      text check (length(team_logo) <= 150000),
  session_date   date not null,
  session_label  text not null check (length(session_label) <= 80),
  minutes        int check (minutes between 0 and 600),
  roster         jsonb not null default '[]'::jsonb check (jsonb_typeof(roster) = 'array' and jsonb_array_length(roster) <= 60),
  open           boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Risposte degli atleti (una per atleta e raccolta; reinviando si aggiorna)
create table if not exists public.rpe_responses (
  token      text not null references public.rpe_surveys (token) on delete cascade,
  player_id  bigint not null,
  rpe        numeric(3, 1) not null check (rpe in (0, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10)),
  updated_at timestamptz not null default now(),
  primary key (token, player_id)
);

-- aggiornamento: id dei giocatori a 53 bit (validi su più dispositivi)
alter table public.rpe_responses alter column player_id type bigint;

alter table public.rpe_surveys enable row level security;
alter table public.rpe_responses enable row level security;

-- Lo staff vede e gestisce solo le proprie raccolte e le relative risposte
drop policy if exists "staff gestisce le proprie raccolte" on public.rpe_surveys;
create policy "staff gestisce le proprie raccolte" on public.rpe_surveys
  for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid());

drop policy if exists "staff legge le risposte" on public.rpe_responses;
create policy "staff legge le risposte" on public.rpe_responses
  for select to authenticated using (exists (select 1 from public.rpe_surveys s where s.token = rpe_responses.token and s.owner = auth.uid()));

drop policy if exists "staff elimina le risposte" on public.rpe_responses;
create policy "staff elimina le risposte" on public.rpe_responses
  for delete to authenticated using (exists (select 1 from public.rpe_surveys s where s.token = rpe_responses.token and s.owner = auth.uid()));

revoke all on public.rpe_surveys, public.rpe_responses from anon;
grant select, insert, update, delete on public.rpe_surveys to authenticated;
grant select, delete on public.rpe_responses to authenticated;

-- Per gli atleti (senza account): leggono solo ciò che serve alla pagina del link
create or replace function public.get_survey(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'team_name', s.team_name,
    'team_primary', s.team_primary,
    'team_secondary', s.team_secondary,
    'team_logo', s.team_logo,
    'session_date', s.session_date,
    'session_label', s.session_label,
    'open', s.open,
    'roster', s.roster,
    'answered', coalesce((select jsonb_agg(r.player_id) from public.rpe_responses r where r.token = s.token), '[]'::jsonb)
  )
  from public.rpe_surveys s
  where s.token = p_token;
$$;

-- Invio (o modifica) dell'RPE da parte dell'atleta
drop function if exists public.submit_rpe(text, int, numeric);
create or replace function public.submit_rpe(p_token text, p_player bigint, p_rpe numeric)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.rpe_surveys;
begin
  select * into s from public.rpe_surveys where token = p_token;
  if not found then
    raise exception 'Link non valido' using errcode = 'P0001';
  end if;
  if not s.open then
    raise exception 'La raccolta è chiusa' using errcode = 'P0001';
  end if;
  if not exists (select 1 from jsonb_array_elements(s.roster) r where (r ->> 'id')::bigint = p_player) then
    raise exception 'Atleta non in elenco' using errcode = 'P0001';
  end if;
  if p_rpe is null or p_rpe not in (0, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10) then
    raise exception 'Valore RPE non valido' using errcode = 'P0001';
  end if;
  insert into public.rpe_responses (token, player_id, rpe, updated_at)
  values (p_token, p_player, p_rpe, now())
  on conflict (token, player_id) do update set rpe = excluded.rpe, updated_at = now();
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.get_survey(text) from public;
revoke all on function public.submit_rpe(text, bigint, numeric) from public;
grant execute on function public.get_survey(text) to anon, authenticated;
grant execute on function public.submit_rpe(text, bigint, numeric) to anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- Sincronizzazione tra i dispositivi dello staff
-- Ogni elemento (squadra, giocatore, partita, resoconto, seduta, RPE) è una riga.
-- Vince la modifica più recente (updated_at = ora della modifica sul dispositivo, in ms).
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.sync_records (
  owner      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text not null,
  id         text not null check (length(id) between 1 and 40),
  data       jsonb,
  deleted    boolean not null default false,
  updated_at bigint not null,
  server_at  timestamptz not null default clock_timestamp(),
  primary key (owner, kind, id)
);
create index if not exists sync_records_pull on public.sync_records (owner, server_at);

-- tipi di elementi: nomi semplici (lettere minuscole), così i tipi nuovi dell'app non richiedono di rieseguire lo script
alter table public.sync_records drop constraint if exists sync_records_kind_check;
alter table public.sync_records add constraint sync_records_kind_check
  check (kind ~ '^[a-z]{2,24}$');

alter table public.sync_records enable row level security;
drop policy if exists "ognuno vede e modifica solo i propri dati" on public.sync_records;
create policy "ognuno vede e modifica solo i propri dati" on public.sync_records
  for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
revoke all on public.sync_records from anon;
grant select, insert, update, delete on public.sync_records to authenticated;

-- Invio di un gruppo di modifiche: aggiorna solo se la modifica è più recente di quella salvata.
-- Restituisce quante righe sono state accettate.
create or replace function public.sync_push(p_rows jsonb)
returns integer
language sql
security invoker
set search_path = public
as $$
  with input as (
    select * from jsonb_to_recordset(p_rows) as x(kind text, id text, data jsonb, deleted boolean, updated_at bigint)
  ), up as (
    insert into public.sync_records as r (owner, kind, id, data, deleted, updated_at, server_at)
    select auth.uid(), kind, id, case when coalesce(deleted, false) then null else data end, coalesce(deleted, false), updated_at, clock_timestamp()
    from input
    on conflict (owner, kind, id) do update
      set data = excluded.data, deleted = excluded.deleted, updated_at = excluded.updated_at, server_at = clock_timestamp()
      where r.updated_at <= excluded.updated_at
    returning 1
  )
  select count(*)::int from up;
$$;

revoke all on function public.sync_push(jsonb) from public;
grant execute on function public.sync_push(jsonb) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- Notifiche "Manda l'RPE" a fine allenamento (anche ad app chiusa)
-- Il database controlla ogni 30 secondi gli allenamenti tecnici dell'orario (sincronizzati
-- da Courtlab) e, appena uno finisce, chiede alla Edge Function "courtlab-push" di mandare
-- la notifica ai dispositivi attivati. Il telefono conferma di averla ricevuta: se la conferma
-- non arriva, la notifica si rimanda (fino a 4 invii in 15 minuti), poi basta.
-- ─────────────────────────────────────────────────────────────────────────────

-- dispositivi attivati (uno per browser/telefono)
create table if not exists public.push_subscriptions (
  endpoint   text primary key check (endpoint ~ '^https://'),
  owner      uuid not null references auth.users (id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  tz         text not null default 'Europe/Rome',
  app_url    text,
  device     text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_subscriptions_owner on public.push_subscriptions (owner);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

-- chiavi delle notifiche e chiave interna del pianificatore (solo il server le legge)
create table if not exists public.push_config (
  id            int primary key default 1 check (id = 1),
  cron_key      text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  vapid_public  text,
  vapid_private jsonb,
  function_url  text,
  created_at    timestamptz not null default now()
);
insert into public.push_config (id) values (1) on conflict (id) do nothing;
alter table public.push_config enable row level security;
revoke all on public.push_config from anon, authenticated;

-- allenamenti già notificati
create table if not exists public.push_log (
  owner    uuid not null,
  event_id text not null,
  sent_at  timestamptz not null default now(),
  primary key (owner, event_id)
);
-- tentativi e conferma del telefono: se il telefono non conferma, la notifica si rimanda
alter table public.push_log add column if not exists attempts int not null default 1;
alter table public.push_log add column if not exists last_try timestamptz not null default now();
alter table public.push_log add column if not exists acked_at timestamptz;
alter table public.push_log enable row level security;
revoke all on public.push_log from anon, authenticated;

-- prove "a schermo spento": notifica programmata dal server dopo qualche minuto
create table if not exists public.push_tests (
  owner  uuid not null references auth.users (id) on delete cascade,
  id     text not null,
  due_at timestamptz not null,
  primary key (owner, id)
);
alter table public.push_tests enable row level security;
revoke all on public.push_tests from anon, authenticated;
grant select, insert, update, delete on public.push_tests to service_role;

grant select, insert, update, delete on public.push_subscriptions, public.push_config, public.push_log to service_role;

-- dispositivi che il servizio di notifiche ha rifiutato (indirizzo scaduto o cambiato dal telefono):
-- restano qui 60 giorni, così l'app e il telefono possono ricollegarli da soli
create table if not exists public.push_gone (
  endpoint   text primary key,
  owner      uuid not null references auth.users (id) on delete cascade,
  tz         text,
  app_url    text,
  device     text,
  gone_at    timestamptz not null default now()
);
alter table public.push_gone enable row level security;
revoke all on public.push_gone from anon, authenticated;
grant select, insert, update, delete on public.push_gone to service_role;

-- la funzione toglie un dispositivo rifiutato (404/410): lo si conserva in push_gone
create or replace function public.push_keep_gone()
returns trigger
language plpgsql
as $$
begin
  if current_user = 'service_role' then
    insert into public.push_gone (endpoint, owner, tz, app_url, device)
    values (old.endpoint, old.owner, old.tz, old.app_url, old.device)
    on conflict (endpoint) do update set gone_at = now();
    -- nessun altro dispositivo: la notifica appena tentata non è arrivata a nessuno,
    -- si ricomincia appena il telefono si ricollega (entro 45 minuti dalla fine dell'allenamento)
    if not exists (select 1 from public.push_subscriptions where owner = old.owner) then
      delete from public.push_log where owner = old.owner and acked_at is null and last_try > now() - interval '5 minutes';
    end if;
  end if;
  return old;
end;
$$;
drop trigger if exists push_keep_gone on public.push_subscriptions;
create trigger push_keep_gone after delete on public.push_subscriptions
  for each row execute function public.push_keep_gone();

-- data + ora locali → istante (null se non validi)
create or replace function public.courtlab_ts(p_date text, p_hm text, p_tz text)
returns timestamptz
language plpgsql
stable
as $$
begin
  return (p_date || ' ' || p_hm)::timestamp at time zone p_tz;
exception when others then
  return null;
end;
$$;

-- quando rimandare una notifica non confermata dal telefono: dopo 3, 5 e 7 minuti (4 invii in tutto)
create or replace function public.push_retry_due(p_attempts int, p_last_try timestamptz)
returns boolean
language sql
stable
as $$
  select p_attempts < 4 and p_last_try <= now() - make_interval(mins => p_attempts * 2 + 1);
$$;

-- allenamenti con RPE finiti da meno di 45 minuti, non ancora gestiti, da notificare:
-- mai notificati, oppure notificati ma non confermati dal telefono e da rimandare
create or replace function public.push_pending()
returns table (owner uuid, event_id text, grp text, start_hm text, end_hm text, venue text)
language sql
stable
security definer
set search_path = public
as $$
  with ev as (
    select r.owner, r.id, r.data,
      public.courtlab_ts(r.data->>'date', r.data->>'end',
        coalesce((select s.tz from public.push_subscriptions s where s.owner = r.owner order by s.updated_at desc limit 1), 'Europe/Rome')) as ends_at
    from public.sync_records r
    where r.kind = 'events' and not r.deleted
      and r.data->>'rpe' = 'true'
      and coalesce(r.data->>'done', 'false') <> 'true'
      and r.data->>'date' between to_char(now() - interval '2 days', 'YYYY-MM-DD') and to_char(now() + interval '2 days', 'YYYY-MM-DD')
      and exists (select 1 from public.push_subscriptions s where s.owner = r.owner)
  )
  , due as (
    select e.owner, e.id, coalesce(e.data->>'group', '') as grp, coalesce(e.data->>'start', '') as start_hm,
      coalesce(e.data->>'end', '') as end_hm, nullif(e.data->>'venue', '') as venue, e.ends_at
    from ev e
    union all
    -- prove a schermo spento
    select t.owner, t.id, 'PROVA a schermo spento', '',
      to_char(t.due_at at time zone coalesce((select s.tz from public.push_subscriptions s where s.owner = t.owner order by s.updated_at desc limit 1), 'Europe/Rome'), 'HH24:MI'),
      'prova, nessuna seduta', t.due_at
    from public.push_tests t
    where exists (select 1 from public.push_subscriptions s where s.owner = t.owner)
  )
  select d.owner, d.id, d.grp, d.start_hm, d.end_hm, d.venue
  from due d
  where d.ends_at <= now() and d.ends_at > now() - interval '45 minutes'
    and not exists (
      select 1 from public.push_log l
      where l.owner = d.owner and l.event_id = d.id
        and (l.acked_at is not null or not public.push_retry_due(l.attempts, l.last_try))
    );
$$;

-- prova a schermo spento (dall'app): il server manda la notifica tra p_minutes minuti
create or replace function public.push_test_later(p_minutes int default 2)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_id text := 'test-' || (extract(epoch from now()) * 1000)::bigint;
  v_due timestamptz := now() + make_interval(mins => greatest(1, least(coalesce(p_minutes, 2), 10)));
begin
  if auth.uid() is null then
    raise exception 'Accesso richiesto';
  end if;
  if not exists (select 1 from public.push_subscriptions where owner = auth.uid()) then
    raise exception 'Nessun dispositivo attivato';
  end if;
  delete from public.push_tests where owner = auth.uid() or due_at < now() - interval '1 day';
  insert into public.push_tests (owner, id, due_at) values (auth.uid(), v_id, v_due);
  return jsonb_build_object('id', v_id, 'due', (extract(epoch from v_due) * 1000)::bigint);
end;
$$;

-- li prende in carico (una volta sola, anche con chiamate contemporanee)
create or replace function public.push_claim()
returns table (owner uuid, event_id text, grp text, start_hm text, end_hm text, venue text)
language sql
volatile
security definer
set search_path = public
as $$
  delete from public.push_log where sent_at < now() - interval '60 days';
  with p as (
    select * from public.push_pending()
  ), ins as (
    insert into public.push_log as l (owner, event_id)
    select p.owner, p.event_id from p
    on conflict (owner, event_id) do update set attempts = l.attempts + 1, last_try = now()
      where l.acked_at is null and public.push_retry_due(l.attempts, l.last_try)
    returning l.owner, l.event_id
  )
  select p.owner, p.event_id, p.grp, p.start_hm, p.end_hm, p.venue
  from p join ins on ins.owner = p.owner and ins.event_id = p.event_id;
$$;

-- attivazione / disattivazione di un dispositivo (dall'app, con l'accesso dello staff)
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_tz text, p_app_url text, p_device text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Accesso richiesto';
  end if;
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'Dispositivo non valido';
  end if;
  delete from public.push_subscriptions where endpoint = p_endpoint;
  insert into public.push_subscriptions (endpoint, owner, p256dh, auth, tz, app_url, device)
  values (
    p_endpoint, auth.uid(), p_p256dh, p_auth,
    case when exists (select 1 from pg_timezone_names where name = p_tz) then p_tz else 'Europe/Rome' end,
    case when p_app_url ~ '^https://' then left(p_app_url, 300) end,
    left(p_device, 120)
  );
  delete from public.push_gone where endpoint = p_endpoint;
end;
$$;

-- il telefono ha cambiato indirizzo per le notifiche (dal service worker, senza accesso):
-- il nuovo prende il posto del vecchio, che fa da prova perché lo conoscono solo il telefono e il server
create or replace function public.push_resubscribe(p_old_endpoint text, p_endpoint text, p_p256dh text, p_auth text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v record;
begin
  if p_old_endpoint is null or p_endpoint !~ '^https://' or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    return false;
  end if;
  if p_old_endpoint = p_endpoint then
    return exists (select 1 from public.push_subscriptions where endpoint = p_endpoint);
  end if;
  select owner, tz, app_url, device into v from public.push_subscriptions where endpoint = p_old_endpoint;
  if not found then
    select owner, tz, app_url, device into v from public.push_gone where endpoint = p_old_endpoint and gone_at > now() - interval '60 days';
  end if;
  if not found then
    return false;
  end if;
  delete from public.push_subscriptions where endpoint in (p_old_endpoint, p_endpoint);
  insert into public.push_subscriptions (endpoint, owner, p256dh, auth, tz, app_url, device)
  values (p_endpoint, v.owner, p_p256dh, p_auth, coalesce(v.tz, 'Europe/Rome'), v.app_url, v.device);
  delete from public.push_gone where endpoint in (p_old_endpoint, p_endpoint) or gone_at < now() - interval '60 days';
  return true;
end;
$$;

-- il telefono conferma di aver ricevuto la notifica (dal service worker, senza accesso):
-- vale solo con l'indirizzo del telefono, che conoscono solo il telefono e il server
create or replace function public.push_ack(p_endpoint text, p_event_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
begin
  if p_endpoint is null or p_event_id is null then
    return false;
  end if;
  select owner into v_owner from public.push_subscriptions where endpoint = p_endpoint;
  if not found then
    select owner into v_owner from public.push_gone where endpoint = p_endpoint;
  end if;
  if v_owner is null then
    return false;
  end if;
  update public.push_subscriptions set updated_at = now() where endpoint = p_endpoint;
  update public.push_log set acked_at = coalesce(acked_at, now()) where owner = v_owner and event_id = p_event_id;
  return found;
end;
$$;

create or replace function public.push_unsubscribe(p_endpoint text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and owner = auth.uid();
$$;

-- stato per la schermata delle notifiche
create or replace function public.push_status(p_endpoint text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cron boolean := false;
begin
  if to_regclass('cron.job') is not null then
    -- (si esegue solo se pg_cron è attivo)
    v_cron := exists (select 1 from cron.job where jobname = 'courtlab-rpe-push' and active);
  end if;
  return jsonb_build_object(
    'function', exists (select 1 from public.push_config where vapid_public is not null and function_url is not null),
    'cron', v_cron,
    'devices', (select count(*) from public.push_subscriptions where owner = auth.uid()),
    'this_device', p_endpoint is not null and exists (select 1 from public.push_subscriptions where endpoint = p_endpoint and owner = auth.uid()),
    -- indirizzo di questo dispositivo rifiutato dal servizio di notifiche: va rifatto
    'this_device_gone', p_endpoint is not null and exists (select 1 from public.push_gone where endpoint = p_endpoint and owner = auth.uid()),
    -- ultime notifiche: invii e conferma del telefono (ms dal 1970)
    'sent', (select coalesce(jsonb_agg(jsonb_build_object(
        'event', l.event_id,
        'first', (extract(epoch from l.sent_at) * 1000)::bigint,
        'last', (extract(epoch from l.last_try) * 1000)::bigint,
        'attempts', l.attempts,
        'acked', (extract(epoch from l.acked_at) * 1000)::bigint
      ) order by l.sent_at desc), '[]'::jsonb)
      from (select * from public.push_log where owner = auth.uid() and sent_at > now() - interval '10 days' order by sent_at desc limit 20) l),
    -- allenamenti con RPE arrivati sul server (ieri e prossimi 14 giorni): l'app controlla che ci siano tutti
    'events', (select coalesce(jsonb_agg(r.id), '[]'::jsonb) from public.sync_records r
      where r.owner = auth.uid() and r.kind = 'events' and not r.deleted and r.data->>'rpe' = 'true'
        and r.data->>'date' between to_char(now() - interval '1 day', 'YYYY-MM-DD') and to_char(now() + interval '14 days', 'YYYY-MM-DD')),
    'v', 4
  );
end;
$$;

revoke all on function public.courtlab_ts(text, text, text) from public;
revoke all on function public.push_pending() from public;
revoke all on function public.push_claim() from public;
revoke all on function public.push_subscribe(text, text, text, text, text, text) from public;
revoke all on function public.push_unsubscribe(text) from public;
revoke all on function public.push_status(text) from public;
revoke all on function public.push_resubscribe(text, text, text, text) from public;
revoke all on function public.push_keep_gone() from public;
revoke all on function public.push_ack(text, text) from public;
revoke all on function public.push_retry_due(int, timestamptz) from public;
revoke all on function public.push_test_later(int) from public;
grant execute on function public.push_claim() to service_role;
grant execute on function public.push_subscribe(text, text, text, text, text, text) to authenticated;
grant execute on function public.push_unsubscribe(text) to authenticated;
grant execute on function public.push_status(text) to authenticated;
grant execute on function public.push_resubscribe(text, text, text, text) to anon, authenticated;
grant execute on function public.push_ack(text, text) to anon, authenticated;
grant execute on function public.push_test_later(int) to authenticated;

-- pianificatore: ogni 30 secondi, e chiama la funzione solo se c'è un allenamento appena finito
do $do$
declare
  v_cmd text := $cmd$
    select net.http_post(
      url := c.function_url,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', c.cron_key),
      body := '{}'::jsonb,
      timeout_milliseconds := 20000
    )
    from public.push_config c
    where c.function_url is not null and exists (select 1 from public.push_pending())
  $cmd$;
begin
  begin
    create extension if not exists pg_net with schema extensions;
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    raise notice 'Attiva le estensioni pg_cron e pg_net (Database → Extensions), poi riesegui: %', sqlerrm;
    return;
  end;
  begin
    perform cron.schedule('courtlab-rpe-push', '30 seconds', v_cmd);
  exception when others then
    perform cron.schedule('courtlab-rpe-push', '* * * * *', v_cmd);
  end;
end;
$do$;
