create table if not exists public.museum_cloud_state (
  room_id text primary key,
  state jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.museum_cloud_state enable row level security;
revoke all on public.museum_cloud_state from public, anon, authenticated;
grant all on public.museum_cloud_state to service_role;

insert into storage.buckets (id, name, public)
values ('museum-photos', 'museum-photos', false)
on conflict (id) do update set public = false;
