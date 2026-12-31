# Museum cloud photo storage

This configures private Supabase Storage for the museum. The browser only needs the project's public URL and anon key; the service-role key and room code stay in Edge Function secrets.

1. Create a Supabase project.
2. Run `migrations/20261223190000_museum_cloud.sql` in the Supabase SQL Editor.
3. Install the Supabase CLI, run `supabase login`, then from the project folder run:

   ```powershell
   supabase link --project-ref YOUR_PROJECT_REF
   supabase secrets set MUSEUM_ROOM_CODE=1507
   supabase functions deploy museum-photos
   ```

   Supabase supplies `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions. Do not add the service-role key to `config.js` or the website.
4. In `config.js`, set `MUSEUM_SUPABASE_URL` and `MUSEUM_SUPABASE_ANON_KEY` from the Supabase project's API settings. The anon key is intended for browser use; never use the service-role key here.

The function validates the museum code, reads/writes gallery metadata with the service role, and stores JPEG files in a private bucket. Until the function is deployed and `config.js` is configured, the museum continues to save photos locally in the browser.
