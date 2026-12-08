begin;

-- Keep the UI and other authorized clients on the same validation rules.
create or replace function public.create_material(p_title text, p_subject text, p_kind text, p_description text, p_content text, p_has_photo boolean default false)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
    v_id uuid;
    v_subject text;
begin
    if not konspektu_private.is_student() then raise exception 'Требуется роль студента' using errcode = '42501'; end if;
    v_subject := btrim(regexp_replace(translate(p_subject, U&'\00A0\202F', '  '), '[[:space:]]+', ' ', 'g'));
    if v_subject is null or char_length(v_subject) not between 2 and 80 then
        raise exception 'Название дисциплины должно содержать от 2 до 80 символов' using errcode = '22023';
    end if;
    insert into public.materials (author_id, title, subject, kind, description, content, has_photo)
    values (auth.uid(), btrim(p_title), v_subject, btrim(p_kind), btrim(coalesce(p_description, '')), btrim(p_content), coalesce(p_has_photo, false))
    returning id into v_id;
    return v_id;
end;
$$;

commit;
