-- Keep a ballot's picks inside its own poll. Hold the voting tables stable
-- through inspection, backfill, and constraint validation.
lock table vote, poll_choice, vote_choice in access exclusive mode;

do $$
begin
  if exists (
    select 1 from vote_choice vc
    join vote v on v.id = vc.vote_id
    join poll_choice c on c.id = vc.choice_id
    where v.poll_id <> c.poll_id
  ) then
    raise exception 'cross-poll ballot choices exist; resolve them before re-running 022';
  end if;
end $$;

alter table vote add constraint vote_id_poll_key unique (id, poll_id);
alter table poll_choice add constraint poll_choice_id_poll_key unique (id, poll_id);
alter table vote_choice add column poll_id text;
update vote_choice vc set poll_id = v.poll_id
  from vote v where v.id = vc.vote_id;
alter table vote_choice
  alter column poll_id set not null,
  add constraint vote_choice_vote_poll_fkey
    foreign key (vote_id, poll_id) references vote (id, poll_id) on delete cascade,
  add constraint vote_choice_choice_poll_fkey
    foreign key (choice_id, poll_id) references poll_choice (id, poll_id) on delete cascade,
  drop constraint vote_choice_vote_id_fkey,
  drop constraint vote_choice_choice_id_fkey;

-- Older writers omit poll_id. Derive it from the vote, then let the same
-- foreign keys validate both parents. Explicit values go straight to the keys.
create function fill_vote_choice_poll_id() returns trigger
language plpgsql as $$
begin
  select v.poll_id into new.poll_id from vote v where v.id = new.vote_id;
  return new;
end $$;

create trigger fill_vote_choice_poll_id
  before insert on vote_choice
  for each row when (new.poll_id is null)
  execute function fill_vote_choice_poll_id();
