create table connect_code (
  code_hash bytea primary key,
  app text not null,
  voter_id text not null references voter (id),
  state_hash bytea not null,
  session_generation bigint not null,
  created_at timestamptz(3) not null,
  expires_at timestamptz(3) not null
);

create index connect_code_expiry on connect_code (expires_at);
