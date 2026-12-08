import { createClient } from 'npm:@supabase/supabase-js@2.89.0';
import { MAX_PHOTO_BYTES, MAX_REQUEST_BYTES, parseMaterialId, readBoundedBody, sniffPhotoMime } from './photo.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (value: object, status: number) => new Response(JSON.stringify(value), {
  status,
  headers: {...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'},
});
const fail = (error: string, status: number) => json({error}, status);
const authOptions = {persistSession: false, autoRefreshToken: false, detectSessionInUrl: false};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: cors});
  if (req.method !== 'POST') return fail('Разрешён только POST', 405);
  const authorization = req.headers.get('authorization') ?? '';
  const token = /^Bearer ([^\s,]+)$/i.exec(authorization)?.[1];
  if (!token) return fail('Войдите в аккаунт', 401);

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) return fail('Сервис загрузки не настроен', 503);
  const reader = createClient(url, anonKey, {auth: authOptions, global: {headers: {Authorization: authorization}}});
  const {data: {user}, error: authError} = await reader.auth.getUser(token);
  if (authError || !user) return fail('Войдите в аккаунт', 401);
  const {data: profile, error: profileError} = await reader.from('profiles').select('role').eq('id', user.id).maybeSingle();
  if (profileError) return fail('Не удалось проверить роль', 503);
  if (profile?.role !== 'student') return fail('Требуется роль студента', 403);

  const type = req.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(type)) return fail('Ожидается форма с фотографией', 415);
  const length = req.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_REQUEST_BYTES)) return fail('Фото должно быть не больше 5 МиБ', 413);

  let form: FormData;
  try {
    const body = await readBoundedBody(req.body);
    if (!body) return fail('Фото должно быть не больше 5 МиБ', 413);
    form = await new Response(body, {headers: {'Content-Type': type}}).formData();
  } catch {
    return fail('Не удалось прочитать форму', 400);
  }
  const id = parseMaterialId(form.get('material_id'));
  const photo = form.get('photo');
  if (!id || !(photo instanceof File) || form.getAll('material_id').length !== 1 || form.getAll('photo').length !== 1) {
    return fail('Нужны идентификатор материала и один файл', 400);
  }
  if (photo.size > MAX_PHOTO_BYTES) return fail('Фото должно быть не больше 5 МиБ', 413);

  const {data: material, error: lookupError} = await reader.from('materials').select('id')
    .eq('id', id).eq('author_id', user.id).eq('status', 'draft').eq('has_photo', true).maybeSingle();
  if (lookupError) return fail('Не удалось проверить черновик', 503);
  if (!material) return fail('Можно загрузить фото только к своему черновику с фото', 403);

  const bytes = new Uint8Array(await photo.arrayBuffer());
  const mime = sniffPhotoMime(bytes);
  if (!mime) return fail('Нужно корректное фото JPEG, PNG или WebP', 415);
  const writer = createClient(url, serviceKey, {auth: authOptions});
  const key = `${id}/photo`;
  const blob = new Blob([bytes], {type: mime});
  const {error: uploadError} = await writer.storage.from('material-photos').upload(key, blob, {
    contentType: mime, upsert: false, cacheControl: '0',
  });
  if (uploadError) {
    const e = uploadError as {statusCode?: string | number; status?: string | number; error?: string};
    if (String(e.statusCode ?? e.status) === '409' || e.error === 'Duplicate' || /already exists/i.test(uploadError.message)) return fail('Фото уже было загружено', 409);
    return fail('Не удалось сохранить фото', 502);
  }
  return json({path: key}, 201);
});
