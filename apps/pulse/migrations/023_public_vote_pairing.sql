-- ADR-0055 pairs public ballots and account links in both directions.
lock table vote, public_vote in access exclusive mode;

do $$
declare
  votes_without_link bigint;
  links_without_vote bigint;
begin
  select count(*) into votes_without_link
    from vote v
    where v.voter_id like 'pv:%'
      and not exists (select 1 from public_vote pv where pv.vote_id = v.id);
  select count(*) into links_without_vote
    from public_vote pv
    where not exists (select 1 from vote v where v.id = pv.vote_id);
  if votes_without_link > 0 or links_without_vote > 0 then
    raise exception 'public ballot pairing: % vote(s) without a link, % link(s) without a vote; resolve them before re-running 023',
      votes_without_link, links_without_vote;
  end if;
end $$;

alter table vote add column public_vote_id uuid;
update vote set public_vote_id = id where voter_id like 'pv:%';

-- IS NOT DISTINCT FROM also rejects NULL on public rows.
alter table vote add constraint vote_public_vote_id_check
  check (public_vote_id is not distinct from
    case when voter_id like 'pv:%' then id end);
create index vote_public_vote_id_idx on vote (public_vote_id)
  where public_vote_id is not null;

create function fill_vote_public_vote_id() returns trigger
language plpgsql as $$
begin
  new.public_vote_id := case when new.voter_id like 'pv:%' then new.id end;
  return new;
end $$;
create trigger fill_vote_public_vote_id
  before insert or update of id, voter_id on vote
  for each row execute function fill_vote_public_vote_id();

-- Existing writers insert the vote first and its link in the same transaction.
alter table vote add constraint vote_public_vote_id_fkey
  foreign key (public_vote_id) references public_vote (vote_id)
  deferrable initially deferred;
