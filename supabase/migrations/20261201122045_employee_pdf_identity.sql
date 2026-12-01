begin;
create table public.employee_pdf_identity (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  full_name text not null check (length(btrim(full_name)) > 0),
  identity_document text,
  social_security_number text
);
alter table public.employee_pdf_identity enable row level security;
revoke all on public.employee_pdf_identity from public, anon, authenticated;
grant select on public.employee_pdf_identity to authenticated;
create policy "Administration can read PDF identities"
  on public.employee_pdf_identity for select to authenticated
  using ((select auth.jwt() ->> 'email') = 'brutal.soul.25@gmail.com');
commit;
