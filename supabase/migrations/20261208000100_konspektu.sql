begin;

create schema konspektu_private;
revoke all on schema konspektu_private from public, anon, authenticated;
grant usage on schema konspektu_private to authenticated;

create table public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    display_name text not null check (char_length(display_name) between 1 and 80),
    role text not null default 'student' check (role in ('student', 'moderator'))
);

create table public.materials (
    id uuid primary key default gen_random_uuid(),
    author_id uuid references public.profiles(id) on delete set null,
    title text not null check (char_length(title) between 3 and 120),
    subject text not null check (char_length(subject) between 2 and 80),
    kind text not null check (char_length(kind) between 1 and 40),
    description text not null check (char_length(description) <= 500),
    content text not null check (char_length(content) between 1 and 15000),
    status text not null default 'draft' check (status in ('draft', 'pending', 'published', 'rejected', 'hidden')),
    has_photo boolean not null default false,
    vote_count integer not null default 0 check (vote_count >= 0),
    vote_total integer not null default 0 check (vote_total >= vote_count and vote_total::bigint <= vote_count::bigint * 5),
    vote_average numeric(3,2) generated always as (round(vote_total::numeric / nullif(vote_count, 0), 2)) stored,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index materials_status_created_idx on public.materials (status, created_at desc);
create index materials_author_idx on public.materials (author_id);

create table public.votes (
    material_id uuid not null references public.materials(id) on delete cascade,
    user_id uuid not null references public.profiles(id) on delete cascade,
    value integer not null check (value between 1 and 5),
    primary key (material_id, user_id)
);
create index votes_user_idx on public.votes (user_id);

create table public.reports (
    id uuid primary key default gen_random_uuid(),
    material_id uuid not null references public.materials(id) on delete cascade,
    reporter_id uuid references public.profiles(id) on delete set null,
    reason text not null check (char_length(reason) between 3 and 1000),
    status text not null default 'open' check (status in ('open', 'kept', 'hidden')),
    created_at timestamptz not null default now(),
    resolved_at timestamptz
);
create unique index reports_one_open_per_person_idx on public.reports (material_id, reporter_id) where status = 'open';
create index reports_reporter_idx on public.reports (reporter_id);
create index reports_status_created_idx on public.reports (status, created_at desc);

create table public.moderation_events (
    id uuid primary key default gen_random_uuid(),
    material_id uuid not null references public.materials(id) on delete cascade,
    report_id uuid references public.reports(id) on delete set null,
    moderator_id uuid references public.profiles(id) on delete set null,
    action text not null check (action in ('approve', 'reject', 'keep', 'hide')),
    note text check (char_length(note) <= 1000),
    created_at timestamptz not null default now()
);
create index moderation_events_created_idx on public.moderation_events (created_at desc);

create function konspektu_private.on_signup()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    insert into public.profiles (id, display_name, role)
    values (new.id, coalesce(nullif(left(btrim(new.raw_user_meta_data ->> 'display_name'), 80), ''), 'Студент'), 'student');
    return new;
end;
$$;
create trigger konspektu_auth_signup after insert on auth.users
for each row execute function konspektu_private.on_signup();

insert into public.profiles (id, display_name, role)
select id, coalesce(nullif(left(btrim(raw_user_meta_data ->> 'display_name'), 80), ''), 'Студент'), 'student'
from auth.users on conflict (id) do nothing;

create function konspektu_private.is_moderator()
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'moderator');
$$;

create function konspektu_private.is_student()
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'student');
$$;

create function konspektu_private.apply_vote_delta()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        update public.materials set vote_total = vote_total + new.value, vote_count = vote_count + 1 where id = new.material_id;
    elsif tg_op = 'UPDATE' then
        update public.materials set vote_total = vote_total + new.value - old.value where id = new.material_id;
    else
        update public.materials set vote_total = vote_total - old.value, vote_count = vote_count - 1 where id = old.material_id;
    end if;
    return null;
end;
$$;
create trigger konspektu_vote_delta after insert or update of value or delete on public.votes
for each row execute function konspektu_private.apply_vote_delta();

revoke all on all functions in schema konspektu_private from public, anon, authenticated;
grant execute on function konspektu_private.is_moderator() to authenticated;

alter table public.profiles enable row level security;
alter table public.materials enable row level security;
alter table public.votes enable row level security;
alter table public.reports enable row level security;
alter table public.moderation_events enable row level security;

revoke all on public.profiles, public.materials, public.votes, public.reports, public.moderation_events from public, anon, authenticated;
grant select on public.materials to anon, authenticated;
grant select on public.profiles, public.votes, public.reports, public.moderation_events to authenticated;

create policy profiles_self on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy materials_published on public.materials for select to anon, authenticated using (status = 'published');
create policy materials_author on public.materials for select to authenticated using (author_id = (select auth.uid()));
create policy materials_moderator on public.materials for select to authenticated using (status <> 'draft' and (select konspektu_private.is_moderator()));
create policy votes_own on public.votes for select to authenticated using (user_id = (select auth.uid()));
create policy reports_own_or_moderator on public.reports for select to authenticated using (reporter_id = (select auth.uid()) or (select konspektu_private.is_moderator()));
create policy moderation_events_moderator on public.moderation_events for select to authenticated using ((select konspektu_private.is_moderator()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('material-photos', 'material-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']);

-- Two policies: eligibility is also restrictive so broad unrelated policies cannot expose these photos.
create policy konspektu_photo_read on storage.objects for select to anon, authenticated using (
    bucket_id = 'material-photos' and (select storage.allow_only_operation('storage.object.get_authenticated'))
    and exists (
        select 1 from public.materials m where m.has_photo and storage.objects.name = m.id::text || '/photo'
    )
);
create policy konspektu_photo_read_scope on storage.objects as restrictive for select to anon, authenticated using (
    bucket_id <> 'material-photos' or (
        (select storage.allow_only_operation('storage.object.get_authenticated')) and exists (
            select 1 from public.materials m where m.has_photo and storage.objects.name = m.id::text || '/photo'
        )
    )
);
-- Only the trusted photo Edge Function may write this bucket; do not enable client PUT/upsert.
create policy konspektu_photo_no_insert on storage.objects as restrictive for insert to anon, authenticated with check (bucket_id <> 'material-photos');
create policy konspektu_photo_no_update on storage.objects as restrictive for update to anon, authenticated
using (bucket_id <> 'material-photos') with check (bucket_id <> 'material-photos');
create policy konspektu_photo_no_delete on storage.objects as restrictive for delete to anon, authenticated using (bucket_id <> 'material-photos');

create function public.create_material(p_title text, p_subject text, p_kind text, p_description text, p_content text, p_has_photo boolean default false)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
    if not konspektu_private.is_student() then raise exception 'Требуется роль студента' using errcode = '42501'; end if;
    insert into public.materials (author_id, title, subject, kind, description, content, has_photo)
    values (auth.uid(), btrim(p_title), btrim(p_subject), btrim(p_kind), btrim(coalesce(p_description, '')), btrim(p_content), coalesce(p_has_photo, false))
    returning id into v_id;
    return v_id;
end;
$$;

create function public.submit_material(p_material_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_material public.materials%rowtype;
begin
    if not konspektu_private.is_student() then raise exception 'Требуется роль студента' using errcode = '42501'; end if;
    select * into v_material from public.materials where id = p_material_id and auth.uid() = author_id for update;
    if not found or v_material.status <> 'draft' then
        raise exception 'Для подачи нужен собственный черновик' using errcode = '42501';
    end if;
    if v_material.has_photo and not exists (
        select 1 from storage.objects where bucket_id = 'material-photos' and name = p_material_id::text || '/photo'
    ) then raise exception 'Сначала загрузите фото' using errcode = '22023'; end if;
    update public.materials set status = 'pending', updated_at = now() where id = p_material_id;
end;
$$;

create function public.set_vote(p_material_id uuid, p_value integer)
returns table(vote_average numeric, vote_count integer) language plpgsql security definer set search_path = '' as $$
begin
    if not konspektu_private.is_student() then raise exception 'Требуется роль студента' using errcode = '42501'; end if;
    if p_value is null or p_value not between 1 and 5 then raise exception 'Оценка должна быть от 1 до 5' using errcode = '22023'; end if;
    perform 1 from public.materials where id = p_material_id and status = 'published' for update;
    if not found then raise exception 'Оценивать можно только опубликованные материалы' using errcode = '42501'; end if;
    insert into public.votes (material_id, user_id, value) values (p_material_id, auth.uid(), p_value)
    on conflict (material_id, user_id) do update set value = excluded.value;
    return query select m.vote_average, m.vote_count from public.materials m where m.id = p_material_id;
end;
$$;

create function public.report_material(p_material_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
    if not konspektu_private.is_student() then raise exception 'Требуется роль студента' using errcode = '42501'; end if;
    perform 1 from public.materials where id = p_material_id and status = 'published' for update;
    if not found then raise exception 'Жалоба доступна только для опубликованного материала' using errcode = '42501'; end if;
    insert into public.reports (material_id, reporter_id, reason) values (p_material_id, auth.uid(), btrim(p_reason))
    on conflict (material_id, reporter_id) where status = 'open' do nothing
    returning id into v_id;
    if v_id is null then raise exception 'По этому материалу ваша жалоба уже рассматривается' using errcode = '23505'; end if;
    return v_id;
end;
$$;

create function public.moderate_material(p_material_id uuid, p_action text, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_material public.materials%rowtype;
begin
    if not konspektu_private.is_moderator() then raise exception 'Требуется роль модератора' using errcode = '42501'; end if;
    if p_action is null or p_action not in ('approve', 'reject') then raise exception 'Неизвестное действие' using errcode = '22023'; end if;
    select * into v_material from public.materials where id = p_material_id and status = 'pending' for update;
    if not found then raise exception 'Заявка уже обработана или не найдена' using errcode = '22023'; end if;
    if p_action = 'approve' and v_material.has_photo and not exists (
        select 1 from storage.objects where bucket_id = 'material-photos' and name = p_material_id::text || '/photo'
    ) then raise exception 'Не найдено фото заявки' using errcode = '22023'; end if;
    update public.materials set status = case when p_action = 'approve' then 'published' else 'rejected' end, updated_at = now()
    where id = p_material_id;
    insert into public.moderation_events (material_id, moderator_id, action, note)
    values (p_material_id, auth.uid(), p_action, nullif(btrim(p_note), ''));
end;
$$;

create function public.resolve_report(p_report_id uuid, p_action text, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_material_id uuid;
begin
    if not konspektu_private.is_moderator() then raise exception 'Требуется роль модератора' using errcode = '42501'; end if;
    if p_action is null or p_action not in ('keep', 'hide') then raise exception 'Неизвестное действие' using errcode = '22023'; end if;
    select material_id into v_material_id from public.reports where id = p_report_id and status = 'open';
    if not found then raise exception 'Жалоба уже обработана или не найдена' using errcode = '22023'; end if;
    -- Serialize with new reports and other moderation decisions for the same material.
    perform 1 from public.materials where id = v_material_id for update;
    update public.reports set status = case when p_action = 'hide' then 'hidden' else 'kept' end, resolved_at = now()
    where id = p_report_id and status = 'open';
    if not found then raise exception 'Жалоба уже обработана или не найдена' using errcode = '22023'; end if;
    if p_action = 'hide' then
        update public.materials set status = 'hidden', updated_at = now() where id = v_material_id and status = 'published';
    end if;
    insert into public.moderation_events (material_id, report_id, moderator_id, action, note)
    values (v_material_id, p_report_id, auth.uid(), p_action, nullif(btrim(p_note), ''));
end;
$$;

revoke all on function public.create_material(text,text,text,text,text,boolean), public.submit_material(uuid),
    public.set_vote(uuid,integer), public.report_material(uuid,text), public.moderate_material(uuid,text,text), public.resolve_report(uuid,text,text)
    from public, anon, authenticated;
grant execute on function public.create_material(text,text,text,text,text,boolean), public.submit_material(uuid),
    public.set_vote(uuid,integer), public.report_material(uuid,text), public.moderate_material(uuid,text,text), public.resolve_report(uuid,text,text)
    to authenticated;

commit;
