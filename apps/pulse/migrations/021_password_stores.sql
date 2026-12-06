-- ADR-0052: account passwords, per-address throttles, and sign-up claims.
create table voter_password (
  voter_id text primary key references voter (id),
  hash text not null,
  set_at timestamptz(3) not null
);

create table password_throttle (
  address_key text primary key,
  row_id uuid not null,
  attempts integer not null,
  window_started_at timestamptz(3) not null,
  day_attempts integer not null,
  day_started_at timestamptz(3) not null,
  blocked_until timestamptz(3) -- Short pause. The daily pause follows day_attempts.
);

create index password_throttle_day_started_at on password_throttle (day_started_at);

alter table pending_claim
  add column pending_password_hash text,
  add column pending_password_binding text,
  add constraint pending_claim_password_pair
    check ((pending_password_hash is null) = (pending_password_binding is null));
