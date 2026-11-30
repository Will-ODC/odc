# ADR-0051: Pulse signs in with Google, then Facebook

- **Status:** accepted (operator decisions D1–D8, 2026-11-29)
- **Date:** 2026-11-29
- **Phase:** 0 (pulse workstream, charter-exempt; issue #547)
- **Amends:** ADR-0033 decisions 2 and 3 (levels and kinds); ADR-0048's
  "Verified voter" meaning and `/trust` copy (D6)

## Context

Pulse signs people in only with an emailed link (ADR-0030), every time. The
operator (2026-11-29) asked for a better way, "prefer google and facebook", and
agreed the order: this ADR, Google sign-in, "add and confirm an email while
signed in", then Facebook. The emailed link stays. Issue #547 also lists Apple,
Microsoft and GitHub; they are out of scope here and reuse this design later.

The operator's principle, verbatim: "the idea is someone should be in full
control of when their information is visible on polls, but toggling should be
extremely simple. and the email confirmation was an attempt to verify someone is
associated with a particular community, and should still be possible for
someone who is already signed in."

What exists: identity is a credential, `voter_credential (kind, value) ->
voter_id`, primary key `(kind, value)`, with levels `none < link < email` and
"a credential's kind is the assurance word it confers" (ADR-0033). Community is
a label from a verified email's domain, written once (ADR-0030). Sessions are
`__Host-pulse_session`, carrying issue time and a revocable generation
(ADR-0031). Sign-in confirms this browser's ballots, keyed by account id
(ADR-0040, ADR-0046). Public-vote polls need a sign-in and show the profile
name or "Verified voter", which `/trust` says means an email was confirmed
(ADR-0048); the cast checks only for a session. The owner is the account
holding the `PULSE_OWNER_EMAIL` email credential (ADR-0037). Sign-in writes
check `Origin` against `PULSE_WEB_ORIGIN`; the auth audit (2026-11-15) found
login CSRF in auto-redeem (#681).

## Decision

1. **Protocol.** Google: OpenID Connect authorization code flow with PKCE
   (S256), `state` and `nonce`, scopes `openid email`, `prompt=select_account`
   (so a shared computer always shows Google's account chooser). Facebook:
   Facebook Login's OAuth 2.0 code flow with `state`, scope `public_profile`
   only (D2: no email is asked for). We rely on no Facebook ID token, and the
   flow's safety does not depend on PKCE; the implementer adds PKCE only if
   Meta's current manual-flow documentation offers it, citing the page in the
   PR.
2. **Flow, and how it fits the existing checks.**
   - `POST /api/sign-in/{provider}/start` (Origin-checked like every sign-in
     write, rate-limited, body `{ returnTo?, mode? }`) makes `state`, `nonce`
     and a PKCE verifier and sets a signed `__Host-pulse_oauth` cookie
     (HttpOnly, Secure, SameSite=Lax, Path=/, HMAC under the session secret
     with its own label). Its payload is
     `{state, nonce, verifier, provider, mode, returnTo, accountId?, generation?, exp}`,
     `exp` ten minutes ahead and **enforced on the server**, not left to the
     cookie's lifetime. It answers `{ url }`; the client calls
     `location.assign(url)`. A fetch, not a link, so the Origin check applies
     and no GET changes state.
   - The provider returns the browser to
     `PULSE_WEB_ORIGIN + /api/sign-in/{provider}/callback` (built from trusted
     config, never `Host`; registered as an exact redirect URI). This is a
     cross-site top-level GET with no usable `Origin`; the `state` match
     against the cookie is the CSRF defence. SameSite=Lax cookies (oauth,
     ballot) are sent on it.
   - The server exchanges the code (server-to-server, client secret, 10 s
     timeout), verifies identity (decision 3), clears the oauth cookie, issues
     the ordinary session cookie with the current generation, confirms this
     browser's ballots exactly as `POST /api/sign-in/redeem` does, and answers
     303 to `PULSE_WEB_ORIGIN + returnTo` (a same-origin path only: one leading
     `/`, no scheme, length-capped; default `/`). Responses are `no-store` and
     `Referrer-Policy: no-referrer`.
   - Failures 303 to `/sign-in?provider_error=<code>`. `state_mismatch` is a
     missing cookie or a `state` that differs, which is what a second tab
     starting another flow causes (one cookie, last start wins); `expired` is
     a cookie past `exp`; `cancelled` is the person declining at the provider;
     `failed` is anything else. The page says "Start again" for the first two.
   - **No provider access, refresh or ID token is stored.** Each is used
     inside the callback and dropped.
   - The person pressed the button in this browser and `state` binds the
     return to it, so the callback signs in directly; #681's "Continue as"
     click exists for emailed links, which anyone can open.
3. **Verifying who it is.**
   - Google ID token, via `jose` (JWKS fetched from Google and cached): RS256
     only (no `none`, no HMAC algorithms); `iss` is `https://accounts.google.com`
     or `accounts.google.com`; `aud` is our client id (and `azp`, if present);
     `exp` in the future and `iat` not ahead, with 60 s skew; `nonce` equals
     the cookie's. The subject is `sub`.
   - Facebook: after the exchange, `GET /debug_token` with the app token must
     say `is_valid`, `type == "USER"`, `app_id` equal to ours and `expires_at`
     in the future; the subject is its `user_id` (app-scoped). Graph calls
     send `appsecret_proof`, and the operator turns on "Require App Secret".
   - The flow is hand-written behind one `IdentityProvider` interface (start
     URL, exchange-and-verify returning `{ kind, subject, email? }`), since
     Facebook is not OIDC; `jose` does the cryptography. Tests use fakes.
4. **Credentials and levels.** New kinds `google` and `facebook`, value = the
   provider's subject, **never the email**, stored as given (not hashed:
   addresses are already stored readably, P8 decision 7, and a keyed hash would
   break every provider sign-in on key rotation). `params` `{}`, `verified_at`
   now.
   - **Levels (D8, operator 2026-11-29): `none < link < email < provider`.**
     This amends ADR-0033 decision 2, the operator's own vocabulary, by the
     operator: "top for now, but there will be a higher verification in the
     future, similar to twitter check". A later, higher level (a check-mark
     style verification) will rank above `provider`, added as a word in
     `assurance.ts` with no migration.
   - ADR-0033 decision 3 is amended: a kind _confers_ a level through a table
     in `assurance.ts`; `email` still confers `email`, and `google` and
     `facebook` confer `provider`.
   - `voter.assurance` is the highest level of the credentials held,
     recomputed in the same transaction that adds or removes one. No
     migration: `kind` and `assurance` are text. **Nothing gates on the level
     today.**
   - Nothing but Facebook data deletion (decision 9) leaves a voter with no
     credential; such an account can never sign in again, and its anonymous
     confirmed votes stay counted under its account id.
5. **Google's email.** Every address from Google goes through `parseEmail`
   before it is compared or stored. Pulse treats it as proven only when it is
   _authoritative_: `email_verified` is true **and** the address is
   `@gmail.com` (or `@googlemail.com`) or the `hd` claim is present and equals
   its domain (Google Workspace). Google controls those mailboxes, so its word
   is as good as our link. Then, and only then, the account holds an `email`
   credential for it (`params {"via":"google"}`), so community (ADR-0030) and
   the owner check (ADR-0037) work unchanged. Any other Google address is not
   stored and creates no `email` credential. **Gmail canonical match:** for
   `gmail.com` and `googlemail.com`, every comparison of an address with
   existing `email` credentials, from any route (emailed-link sign-in,
   `POST /api/me/emails`, Google, and the `PULSE_OWNER_EMAIL` check), uses a
   canonical form (dots and any `+tag` removed from the local part,
   `googlemail.com` read as `gmail.com`). The address is still stored as
   given. On a Google match, Google attaches to that account and no second
   `email` credential is added. Where existing accounts already hold two
   addresses with one canonical form, an exact match wins, else the
   earliest-proved credential.
6. **Linking. Decided (D1, operator 2026-11-29): only authoritative Google
   addresses link. Decided (D3): anything another account holds is refused
   and explained; accounts never merge** (P8 decision 5). A credential belongs
   to one account. Google sign-in finds the account by `(google, sub)`.
   - **Returning:** if the address is now authoritative and nobody holds it as
     an `email` credential, it is added (community filled only if `null`); if
     someone else holds it, it is ignored.
   - **New, authoritative address held by an existing account:** attach
     `google` to that account. Whoever controls the Google account controls
     the mailbox, so no takeover is added.
   - **New, non-authoritative address:** only when `email_verified` is true is
     it compared with existing `email` credentials; an unverified address is
     treated as absent, so the lookup is no oracle. On a match, create nothing
     and 303 to a page: "That address has a Pulse account. Sign in with the
     emailed link, then connect Google from Account." The person sees only
     their own address.
   - **Otherwise** create a new account (D7: an account with no verified
     email may exist; it has no community until it adds one). One
     transaction, voter plus credentials; a concurrent first sign-in loses on
     the primary key and retries the lookup, as race-2 does today. If the
     address's domain names several communities, the account gets
     `community: null` and picks later (#440); the redirect flow has no
     `choose_community` step.
   - Facebook sign-in never links by itself.
   - **Connect** (adding a provider while signed in) uses the start route with
     `mode: "connect"`; the cookie holds the session's `accountId` and
     `generation`, and the callback refuses unless both still match the
     current session. A credential another account holds is refused (D3);
     Connect never adds an authoritative email held by another account.
   - **Recent sign-in.** Connect, Disconnect and `POST /api/me/emails` require
     a session issued in the last 10 minutes, else 403 `reauth_required` and
     the client restarts sign-in. For Connect it is checked at start and again
     at the callback. No route other than a completed sign-in (link redeem or
     provider callback) may produce a newer issue time.
   - **Disconnect.** Account lists connected methods (`/api/me` gives `connected`
     kinds and the account's own `emails`), each with Disconnect:
     `POST /api/me/credentials/disconnect { kind, email? }` (Origin-checked,
     recent sign-in; `email` names which address when `kind` is `email`).
     Refused 409 `last_credential` for the account's last credential. It
     advances the session generation, so every other session ends; the
     current session is re-issued under the new generation **keeping its
     original issue time and expiry**. Community stays (a label, ADR-0030);
     removing the `PULSE_OWNER_EMAIL` credential removes ownership.
   - **Notices.** Connecting a provider, adding an email (on redeem) and every
     Disconnect each send a notice to every `email` credential the account
     holds afterwards; a Disconnect of an `email` also notifies the removed
     address. Sent after the transaction commits, best effort; failures are
     logged through `logFault` as class and code only, never the address. An
     account with no email gets no notice.
   - Linking keeps one account id, so every confirmed vote (ADR-0040 codes are
     keyed by account id) stays confirmed. ADR-0033 slice 2 (guest upgrade) is
     still unbuilt, so provider sign-in touches the ballot cookie only by
     confirming it, as redeem does.
7. **Add and confirm an email while signed in.** `POST /api/me/emails` with
   `{ email, community? }` (recent sign-in, Origin-checked, same limits as
   `POST /api/sign-in`, same `choose_community` picker since this is a JSON
   request) sends a link worded "Someone signed in to Pulse asked to add this
   address". The pending claim records the requesting account (new nullable
   `pending_claim.attach_to`, next free migration number). Redeem checks the
   session **before** `markUsed`: a browser not signed in as that account gets
   409 `account_changed` and the link is not spent, so it still works on the
   right device. Otherwise an attacker signed in as themselves could get a
   victim to attach the victim's address to the attacker's account. On redeem
   the account gains the `email` credential; its community is set from the
   domain **only if it is `null`** (changing or adding communities is #440).
   Whether the address is taken is decided only at redeem (no enumeration at
   request time), by D3.
8. **Privacy and visibility.** Stored from a provider: the subject, and for
   Google only an authoritative address. Never a name, photo, locale or
   friend list; nothing from a provider is ever shown, on polls or anywhere.
   `/api/me` adds `connected` (kinds only, never a subject) and `emails`, and
   its `email` may be `null` for an account with no `email` credential
   (Facebook-only, or Google with a non-authoritative address).
   - **Public-vote polls (D6, operator 2026-11-29): any signed-in account may
     vote.** The cast rule is unchanged (a session). What changes is the
     claim: a voter with no profile name shows as **"Signed-in voter"**
     (label decided by the operator, 2026-11-29) instead of "Verified voter", and `/trust` says it means only that the
     person signed in (with an emailed link, Google or Facebook), not that an
     email was confirmed. The new label joins the reserved display names
     by the same structural key as "Verified voter" (`isReservedName` and
     `pulse_reserved_name_key`, migration 019: NFKC, lower-case, drop
     `IGNORED_IN_NAME`, so "Signed in voter" and "signed-in voter" are
     caught), in a migration that first refuses to run over existing rows, as
     018/019 do. Before it is deployed to production, the operator checks no
     profile uses the name. "Verified voter" stays refused. This ships before
     any provider goes live, so the copy never claims more than is built
     (ADR-0039).
   - **Confirmed counts (ADR-0040, ADR-0046).** A provider sign-in confirms
     ballots like a link does, so every "confirmed by email" /
     "Email-confirmed" label becomes "confirmed by sign-in" / "Signed-in
     votes", and `/trust` says "Signed-in votes count once per account per
     question… Two accounts count twice, for example an email and a Facebook
     account; this does not prove each voter is a different person." Same step
     as the label, before any provider goes live.
   - **"Show my name on public votes" (D4, operator 2026-11-29).** One switch
     on Account and beside the public-vote notice, on by default so nothing
     changes for anyone until they flip it. Off shows "Signed-in voter" on
     every public vote, closed polls included, read live like a rename.
     Scraped copies are not taken back. A small follow-up, step 11.
   - Today's other controls stay: anonymous by default, a notice before any
     public vote, removal until close, and an opt-in profile name.
9. **Operations.**
   - Env vars: `PULSE_GOOGLE_CLIENT_ID`, `PULSE_GOOGLE_CLIENT_SECRET`,
     `PULSE_FACEBOOK_APP_ID`, `PULSE_FACEBOOK_APP_SECRET`; the secrets are
     Railway secrets. A provider is on only when both of its values are set; a
     half-configured provider stops startup, naming the missing variable, as
     other `main.ts` settings do. `GET /api/sign-in/providers` tells the
     client which buttons to show. Declare them in turbo `env`.
   - Console setup the operator does in a browser: a Google Cloud OAuth client
     (Web), consent screen (name, support email, authorized domain, home page
     and privacy policy links, published "In production"), the exact redirect
     URI; a Facebook app with Facebook Login, the exact redirect URI, "Require
     App Secret" on, privacy policy URL, data-deletion callback URL, app icon
     and category, switched to Live. Whether `public_profile` needs app review
     is checked in the console at that time. Pulse has no privacy policy page;
     one (`/privacy`, operator-approved copy) must be live before either goes
     public.
   - **Facebook data deletion (D5, operator 2026-11-29: full automatic).**
     `POST /api/facebook/data-deletion` is exempt from the Origin check (Meta
     calls it), has its own rate limit and a form-urlencoded body parser. It
     requires `algorithm == "HMAC-SHA256"`, checks the `signed_request` HMAC
     under the app secret in constant time, deletes that `facebook`
     credential and advances the account's session generation. If it was the
     account's last credential, the profile is hidden and its public votes on
     open polls are removed. It answers `{ url, confirmation_code }` whether
     or not a credential existed, and the status URL says the request is done.
   - Rate limits: start and callback get their own per-IP limit (in memory,
     per instance, as today's caution says).
   - Sign-out and revocation are unchanged (ADR-0031): one generation for
     every way in. Pulse sign-out does not sign anyone out of Google.
   - Logging: one line per callback with provider and outcome code
     (`created`, `signed_in`, `linked`, `refused:<reason>`). Never a code,
     state, token, subject or address. `jose` and provider errors are logged
     only as class and `code`, through `logFault` (#503); never `.payload`,
     `.cause` or a response body. The callback's query holds the code, so the
     query-stripping logger and nginx `pulse_no_query` must cover it, and the
     audit's error-log item 7 applies as it does to redeem.
   - Tests: no real network. An in-process fake OIDC server on loopback with
     its own RSA key and JWKS drives the Google adapter: wrong `aud`/`iss`,
     expired, wrong nonce, bad signature, `alg: none`, missing, expired or
     mismatched state cookie (two tabs), replayed callback, unverified and
     non-authoritative email, Gmail dot and `+tag` variants, Connect with a
     changed session, stale session at Connect start and at its callback,
     **Disconnect does not refresh the session's issue time**, concurrent
     first sign-ins (Postgres, lock barrier). A fake Graph server does the
     same for Facebook, including the signed request. The integration
     workspace uses the fakes. An `odc-security-auditor` review precedes
     turning Google on in production (#547 acceptance).

## Operator decisions needed

All answered by the operator on 2026-11-29; kept as the record.

- **D1. Linking a Google sign-in to an existing email account.** Decided:
  option 1, "Only Gmail/Google work": only when Google's address is
  authoritative (Gmail, or Workspace `hd`). Not chosen: whenever
  `email_verified` is true; never automatically.
- **D2. Facebook's email.** Decided: option 1, do not ask for it. Not chosen:
  ask for it as an untrusted suggestion.
- **D3. Adding or connecting something another account already holds.**
  Decided: option 1, refuse and explain; never merge. Not chosen: move it
  when the other account is empty; merge the accounts.
- **D4. A "show my name" switch.** Decided: option 1, one "Show my name on
  public votes" switch, a small follow-up. Not chosen: today's controls only;
  a per-vote choice.
- **D5. Facebook data deletion.** Decided: option 1, the automatic callback,
  including hiding the profile and removing public votes on open polls when it
  was the last credential. Not chosen: credential only; an instructions URL.
- **D6. Public-vote polls for accounts with no `email` credential.** Decided:
  option 2, any signed-in account may vote; the label and `/trust` copy say
  "signed in". Label decided by the operator (2026-11-29): "Signed-in voter". Not chosen: require an email first.
- **D7. Allow an account with no verified email?** Decided: option 1, yes;
  no community until one is added. Not chosen: require an email before
  creating the account; such votes unconfirmed until an email is added.
- **D8. Where provider sign-in ranks.** Decided: above email, "top for now,
  but there will be a higher verification in the future, similar to twitter
  check": `none < link < email < provider`. Not chosen: between `link` and
  `email`; one rung per provider; no new rung.

## Build order (each its own small PR)

See ADR-0052 (email and password sign-in, accepted): it goes before step 3,
reuses step 2 (merged in #757), and counts a password sign-in as a
completed sign-in for the recent-sign-in rule.

1. This ADR.
2. Server, no routes: kinds `google`/`facebook`, level `provider` above
   `email`, store `create(voter, credentials[])`, `attach` and `detach`,
   assurance recomputed, both stores with conformance tests.
3. Server and web: `email` nullable, `connected` and `emails` on `/api/me`,
   pulse-web types and "Signed in as" copy for a null email; the "Signed-in
   voter" label, its reserved-name migration and the `/trust` copy (D6),
   and the "confirmed by email" labels on vote cards, results, chart and
   Progress.
   Before any provider goes live.
4. Server: Google start, callback, providers list, sign-in mode, `jose`, fake
   OIDC server tests, env vars, the Gmail canonical comparison on every route
   (decision 5); `API.md`, `DEPLOY.md`. Off unless configured,
   and **switched off in production until step 5 has merged**.
5. Server: Connect mode, recent-sign-in rule (`reauth_required`, at start and
   callback), notices, `POST /api/me/credentials/disconnect` keeping the
   session's issue time.
6. Mockup of the sign-in page and Account "Connected" with Disconnect
   (odc-design, provider brand rules), for the operator.
7. Web: "Continue with Google", the error and "connect from Account" pages,
   Account connect and disconnect, `/privacy`; UI review. Then the security
   audit, the operator's Google console setup, production on.
8. Server: add and confirm an email while signed in (`attach_to` migration),
   D3, its notice.
9. Web: "Add an email" on Account; UI review.
10. Server: Facebook start and callback, data-deletion callback and status
    page, fake Graph tests. Then web: the Facebook button; UI review; console
    setup; Live.
11. "Show my name on public votes" (D4), server and web; UI review.

## Consequences

- Most people sign in with one press. Gmail and Workspace people land in the
  same account whether they use Google or the link, keeping their confirmed
  votes. Others with an existing account must connect once.
- One person can still hold several accounts (an email account and a separate
  Facebook account, or a Google account on a non-authoritative address signed
  in before the emailed link); confirmed counts stay "one per account", never
  "one per human" (ADR-0046).
- A public vote now shows only that someone signed in, not that an email was
  confirmed; a free Facebook or Google account is enough (D6). This is the
  operator's trade, stated plainly on `/trust`.
- `provider` ranks above `email` by the operator's choice, though a provider
  account on a non-authoritative address proves less to Pulse than its own
  link. Nothing gates on the level yet; a future gate must weigh this: a
  future `assurance >= email` gate would admit a Facebook-only account. The
  owner check is unaffected because it reads the credential.
- Pulse now trusts Google for authoritative addresses, including the owner's:
  whoever controls the owner's Google account is the owner. It always
  controlled the mailbox, so this widens nothing.
- A stolen session cannot become a lasting way in: adding or removing one
  needs a fresh sign-in, Disconnect cannot freshen a session, and each change
  is announced by email when the account has one.
- In-app browsers (Instagram, Facebook Messenger) often refuse Google sign-in;
  the emailed link stays on the page as the fallback.

### Documents reconciled

None is edited in this PR (the brief limits it to this file). Later PRs owe:

- **ADR-0033**: decision 2's levels become `none < link < email < provider`
  (operator, D8) and decision 3 ("a kind is the level word") is amended by
  decision 4. Not edited; ADRs are a dated record.
- **ADR-0048**: amended by D6. "Sign in with email to vote", "Verified
  voter" and decision 13's `/trust` lines ("'Verified' means only that an
  email address was confirmed") are replaced by "Signed-in voter" and "signed
  in" (step 3); decision 8's reserved names gain the new label. Not edited.
- **ADR-0040 / ADR-0046**: "confirmed by email" wording becomes "confirmed
  by sign-in" (step 3). Not edited.
- **`apps/pulse/API.md`**: new routes, `/api/me` shape, public-vote label,
  confirmed counts,
  the "Identity is an email address and nothing stronger" paragraph (steps 3,
  4, 5, 8, 10, 11).
- **`apps/pulse/DEPLOY.md`**: env vars, console setup, privacy and deletion
  URLs, outbound hosts (Google token and JWKS, Facebook Graph) (steps 4, 10).
- **`apps/pulse/README.md`**, **`apps/pulse/CLAUDE.md`** ("email magic-link
  identity" pillar, `src/identity/` layout), **`apps/pulse-web/CLAUDE.md`** if
  it names sign-in as email-only (steps 4, 7).
- **`docs/plans/pulse.md`**: P8 records provider credentials, the new level
  order and that slice 2 is still open (step 2).
- **`/trust` copy** in `apps/pulse-web` (steps 3 and 11).
- **Issue #547**: scope Google then Facebook here; Apple, Microsoft, GitHub
  later. Its open questions are answered here: which providers first (Google,
  then Facebook), an account with no verified email (D7), and the privacy
  notice (`/privacy`, decision 9). **`memory/pulse.md`**: at merge, on master.

## Charter check

**Pulse is charter-exempt** (`apps/pulse/CLAUDE.md`). The two boundaries that
survive: no reads or writes into `services/`, `contracts/` or `tools/`
(honoured: Pulse's own tables and code only), and no copy claiming more than is
built (ADR-0039; honoured: step 3 changes "Verified voter" to "Signed-in voter"
and the `/trust` copy before any provider goes live).
