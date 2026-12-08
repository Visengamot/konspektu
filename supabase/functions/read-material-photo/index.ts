import { createClient } from 'npm:@supabase/supabase-js@2.103.0';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const headers = {...cors, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'};
const authOptions = {persistSession: false, autoRefreshToken: false, detectSessionInUrl: false};
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const fail = (status: number, error: string) => new Response(JSON.stringify({error}), {
  status, headers: {...headers, 'Content-Type': 'application/json; charset=utf-8'},
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers});
  if (req.method !== 'POST') return fail(405, 'Разрешён только POST');
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) return fail(503, 'Хранилище не настроено');
  let input: unknown;
  try {
    const reader = req.body?.getReader();
    if (!reader) return fail(400, 'Не указан материал');
    const buf = new Uint8Array(512);
    let size = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        if (size + value.byteLength > buf.length) {
          await reader.cancel().catch(() => undefined);
          return fail(413, 'Запрос слишком велик');
        }
        buf.set(value, size);
        size += value.byteLength;
      }
    } finally { reader.releaseLock(); }
    input = JSON.parse(new TextDecoder().decode(buf.subarray(0, size)));
  } catch { return fail(400, 'Не удалось прочитать запрос'); }
  const id = (input as {material_id?: unknown} | null)?.material_id;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return fail(400, 'Неверный идентификатор');
  const auth = req.headers.get('authorization') ?? '';
  const token = /^Bearer ([^\s,]+)$/i.exec(auth)?.[1];
  const reader = createClient(url, anonKey, {auth: authOptions,
    global: token && token !== anonKey && !token.startsWith('sb_publishable_') ? {headers: {Authorization: `Bearer ${token}`}} : {},
  });
  // Authorize against the current material row with the caller's scope before the privileged storage read.
  const canRead = () => reader.from('materials').select('id').eq('id', id).eq('has_photo', true).maybeSingle();
  const first = await canRead();
  if (first.error || !first.data) return fail(404, 'Фото недоступно');
  const store = createClient(url, serviceKey, {auth: authOptions});
  const {data: file, error} = await store.storage.from('material-photos').download(`${id}/photo`);
  if (error || !file || !imageTypes.has(file.type) || file.size < 1 || file.size > 5242880) return fail(404, 'Фото недоступно');
  // Recheck visibility in case a moderation decision was made during the storage request.
  const second = await canRead();
  if (second.error || !second.data) return fail(404, 'Фото недоступно');
  return new Response(file, {status: 200, headers: {...headers, 'Content-Type': file.type}});
});
