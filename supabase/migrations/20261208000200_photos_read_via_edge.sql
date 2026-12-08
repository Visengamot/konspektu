begin;

-- Client-side download is deliberately disabled. The photo Edge function first
-- checks the material under the caller's RLS scope, then reads this private
-- bucket using its own privileged Storage credential.
drop policy konspektu_photo_read on storage.objects;
drop policy konspektu_photo_read_scope on storage.objects;
create policy konspektu_photo_no_client_read on storage.objects as restrictive for select to anon, authenticated
    using (bucket_id <> 'material-photos');

commit;
