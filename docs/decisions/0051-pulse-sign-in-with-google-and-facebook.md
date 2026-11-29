# ADR-0051: Pulse signs in with Google, then Facebook

- **Status:** proposed
- **Date:** 2026-11-29
- **Phase:** 0 (pulse workstream, charter-exempt; issue #547)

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
`__Host-pulse_session` with a revocable generation (ADR-0031). Sign-in confirms
this browser's ballots, keyed by account id (ADR-0040, ADR-0046). Public-vote
polls need "an email sign-in" and show the profile name or "Verified voter"
(ADR-0048). The owner is the account holding the `PULSE_OWNER_EMAIL` email
credential (ADR-0037). Sign-in writes check `Origin` against `PULSE_WEB_ORIGIN`;
the auth audit (2026-11-15) found login CSRF in auto-redeem (#681).

## Decision

1. **Protocol.** Google: OpenID Connect authorization code flow with PKCE
   (S256), `state` and `nonce`, scopes `openid email`, `prompt=select_account`
   (so a shared computer always shows Google's account chooser). Facebook:
   Facebook Login for the web, which is OAuth 2.0 (its OIDC ID token is offered
   only for Limited Login on iOS, so we do not rely on it); same code flow,
   `state`, PKCE parameters sent, scope `public_profile` only.
2. **Flow, and how it fits the existing checks.**
   - `POST /api/sign-in/{provider}/start` (Origin-checked like every sign-in
     write, rate-limited, body `{ returnTo? }`) creates `state`, `nonce` and a
     PKCE verifier, sets them in a signed `__Host-pulse_oauth` cookie
     (HttpOnly, Secure, SameSite=Lax, Path=/, 10 minutes, HMAC under the
     session secret with its own label), and answers `{ url }`. The client then
     calls `location.assign(url)`. A fetch, not a link, so the Origin check
     applies and no GET changes state.
   - The provider returns the browser to
     `PULSE_WEB_ORIGIN + /api/sign-in/{provider}/callback` (built from trusted
     config, never `Host`; registered as an exact redirect URI). This is a
     cross-site top-level GET, so it carries no usable `Origin`; the `state`
     match against the cookie is the CSRF defence, and a missing or mismatched
     cookie refuses. SameSite=Lax cookies (oauth, ballot) are sent on it.
   - The server exchanges the code at the provider's token endpoint
     (server-to-server, client secret, PKCE verifier, 10 s timeout), verifies
     identity (decision 3), clears the oauth cookie, issues the ordinary
     session cookie with the current generation, confirms this browser's
     ballots exactly as `POST /api/sign-in/redeem` does, and answers 303 to
     `PULSE_WEB_ORIGIN + returnTo` (a same-origin path only: starts with one
     `/`, no scheme, length-capped; default `/`). Failures 303 to
     `/sign-in?provider_error=<code>`. Responses are `no-store` and
     `Referrer-Policy: no-referrer`.
   - **No provider access, refresh or ID token is stored.** Each is used
     inside the callback and dropped.
   - Because the person pressed the button in this browser and `state` binds
     the return to it, the callback signs in directly; #681's "Continue as"
     click exists for emailed links, which can be opened by anyone.
3. **Verifying who it is.**
   - Google ID token, via `jose` (JWKS fetched from Google and cached): RS256
     signature only (no `none`, no HMAC algorithms); `iss` is
     `https://accounts.google.com` or `accounts.google.com`; `aud` is our client
     id (and `azp`, if present); `exp` in the future and `iat` not ahead, with
     60 s skew; `nonce` equals the cookie's. The subject is `sub`.
   - Facebook: after the exchange, `GET /debug_token` with the app token must
     say `is_valid` and `app_id` equal to ours; the subject is its `user_id`
     (app-scoped, stable for our app). Graph calls send `appsecret_proof`.
   - The flow is hand-written behind one `IdentityProvider` interface (start
     URL, exchange-and-verify returning `{ kind, subject, email? }`), since
     Facebook is not OIDC; `jose` does the cryptography. Tests use fakes.
4. **Credentials.** New kinds `google` and `facebook`, value = the provider's
   subject, **never the email**, stored as given (not hashed: addresses are
   already stored readably, P8 decision 7, and a keyed hash would break every
   provider sign-in on key rotation). `params` `{}`, `verified_at` now.
   ADR-0033 decision 3 is amended: a kind _confers_ a level, through a table in
   `assurance.ts`. A new level `provider` sits between `link` and
   `email`. A provider account shows someone holds an account a
   company checked in ways Pulse cannot see; an emailed link is a proof Pulse
   made itself. `voter.assurance` becomes the highest level of the credentials
   held, raised in the same transaction that adds one, never lowered. No
   migration: `kind` and `assurance` are text.
5. **Google's email.** Pulse treats Google's address as proven only when it is
   _authoritative_: `email_verified` is true **and** the address is
   `@gmail.com` or the `hd` claim is present and equals its domain (Google
   Workspace). Google controls those mailboxes, so its word is as good as our
   link. Then, and only then, the sign-in also holds an `email` credential for
   that address (`params {"via":"google"}`), so community (ADR-0030),
   public-vote polls (ADR-0048) and the owner check (ADR-0037) work unchanged.
   Any other Google address is not stored and creates no `email` credential.
   Facebook's email is not requested.
6. **Linking.** Nothing ever merges (P8 decision 5); a credential belongs to one
   account. Google sign-in finds the account by `(google, sub)`; if none:
   - authoritative email held by an existing account: attach `google` to it
     (D1). Takeover risk is nil here, since whoever controls the Google account
     controls the mailbox;
   - non-authoritative email equal to an existing account's: create nothing,
     303 to a page saying "That address has a Pulse account. Sign in with the
     emailed link, then connect Google from Account." (The person sees only
     their own address, so nothing is enumerated.)
   - otherwise create a new account (one transaction, voter plus credentials;
     a concurrent first sign-in loses on the primary key and retries the
     lookup, as race-2 does today).
   - Facebook sign-in never links by itself.
   - A second provider is added only by **Connect** while signed in: the start
     route with `mode: "connect"` in the oauth cookie; the callback attaches to
     the session's account and refuses if the session changed.
   - Linking keeps one account id, so every confirmed vote (ADR-0040 codes are
     keyed by account id) stays confirmed. ADR-0033 slice 2 (guest upgrade) is
     still unbuilt; nothing creates a credential-less voter, so provider
     sign-in touches the ballot cookie only by confirming it, as redeem does.
7. **Add and confirm an email while signed in.** `POST /api/me/emails` with
   `{ email, community? }` (signed in, Origin-checked, same limits as
   `POST /api/sign-in`) sends a link worded "Someone signed in to Pulse asked
   to add this address". The pending claim records the requesting account
   (migration 021, nullable `pending_claim.attach_to`). Redeeming it requires
   the browser to be signed in as that account, else 409 `account_changed`;
   otherwise an attacker signed in as themselves could get a victim to attach
   the victim's address to the attacker's account. On redeem the account gains
   a second `email` credential and `email` level; its community is set from the
   domain (same tie-break and `choose_community` picker) **only if it is
   `null`**. Changing or adding communities is #440. Whether the address is
   taken is decided only at redeem (no enumeration at request time), by D3.
8. **Privacy and visibility.** Stored from a provider: the subject, and for
   Google only an authoritative address. Never a name, photo, locale or
   friend list; nothing from a provider is ever shown, on polls or anywhere.
   Public-vote polls still show only the self-chosen profile name or
   "Verified voter". `/api/me` adds `connected: ["email","google"]` (kinds
   only, never a subject) and its `email` may be `null` for a Facebook-only
   account. Today's control is: anonymous by default, a notice before any
   public vote, removal until close, and an opt-in profile name. Whether to add
   one "show my name" switch is D4.
9. **Operations.**
   - Env vars: `PULSE_GOOGLE_CLIENT_ID`, `PULSE_GOOGLE_CLIENT_SECRET`,
     `PULSE_FACEBOOK_APP_ID`, `PULSE_FACEBOOK_APP_SECRET`; the two secrets are
     Railway secrets. A provider is on only when both of its values are set;
     one without the other refuses start. `GET /api/sign-in/providers` tells
     the client which buttons to show. Declare them in turbo `env`.
   - Console setup the operator does in a browser: a Google Cloud OAuth client
     (Web), consent screen (name, support email, authorized domain, home page
     and privacy policy links, published "In production"), the exact redirect
     URI; a Facebook app with Facebook Login, the exact redirect URI, privacy
     policy URL, data-deletion callback URL, app icon and category, switched to
     Live. `public_profile` needs no app review today; recheck in the console.
     Pulse has no privacy policy page; one (`/privacy`, operator-approved
     copy) must be live before either goes public.
   - Facebook data deletion: `POST /api/facebook/data-deletion` verifies the
     `signed_request` HMAC with the app secret, deletes that `facebook`
     credential, answers `{ url, confirmation_code }`, and the status URL says
     it is done (D5). Votes, profiles and posts are Pulse's, not Facebook's.
   - Rate limits: start and callback get their own per-IP limit (in memory,
     per instance, as today's caution says).
   - Sign-out and revocation are unchanged (ADR-0031): one generation for
     every way in. Pulse sign-out does not sign anyone out of Google.
   - Logging: one line per callback with provider and outcome code
     (`created`, `signed_in`, `linked`, `refused:<reason>`). Never a code,
     state, token, subject or address. The callback's query holds the code, so
     the query-stripping logger and nginx `pulse_no_query` must cover it, and
     the audit's error-log item 7 applies to it as it does to redeem.
   - Tests: no real network. An in-process fake OIDC server on loopback with
     its own RSA key and JWKS drives the Google adapter: wrong `aud`/`iss`,
     expired, wrong nonce, bad signature, `alg: none`, missing or mismatched
     state cookie, replayed callback, unverified and non-authoritative email,
     concurrent first sign-ins (Postgres, lock barrier). A fake Graph server
     does the same for Facebook, including the signed request. The
     integration workspace uses the fakes. An `odc-security-auditor` review
     precedes turning Google on in production (#547 acceptance).

## Operator decisions needed

- **D1. Linking a Google sign-in to an existing email account.**
  1. (Recommended) Only when Google's address is authoritative (Gmail, or
     Workspace `hd`); others sign in by link and connect Google from Account.
  2. Whenever `email_verified` is true. Simpler, but a Google account made
     on a non-Google address that later changed hands could take over.
  3. Never automatically; always prove the email link first.
- **D2. Facebook's email.**
  1. (Recommended) Do not ask for it. Facebook-only people add an email to
     join a community (decision 7).
  2. Ask for it, show it as a suggestion in "Add an email", never trust it.
- **D3. Adding or connecting something another account already holds.**
  1. (Recommended) Refuse and explain: "That belongs to another Pulse
     account. Sign in with it instead."
  2. Move it, but only when the other account holds nothing else (no
     profile, posts, contributions, public votes or grants).
  3. Merge the two accounts. Not recommended: breaks "nothing ever merges"
     and the confirmed-vote and public-vote keys.
- **D4. A "show my name" switch.**
  1. (Recommended, small follow-up) One switch on Account and beside the
     public-vote notice: "Show my name on public votes". Off shows "Verified
     voter" everywhere, read live like a rename.
  2. Keep today's controls only (profile name opt-in, removal until close).
  3. A per-vote choice at cast time. Conflicts with ADR-0048 ("the poll
     decides, never the voter").
- **D5. Facebook data deletion.**
  1. (Recommended) The automated callback in decision 9.
  2. An instructions URL only; the operator deletes by hand on request.
- **D6. Facebook-only people and public-vote polls.**
  1. (Recommended) They must add and confirm an email first, so "Verified
     voter" keeps meaning "an email was confirmed".
  2. Let any signed-in account vote, and change "Verified voter" and the
     `/trust` copy to mean "signed in".

## Build order (each its own small PR)

1. This ADR.
2. Server, no routes: kinds `google`/`facebook`, level `provider`, store
   `create(voter, credentials[])` and `attach`, assurance raised on attach,
   both stores with conformance tests.
3. Server: Google start, callback, providers list, sign-in and connect modes,
   `jose`, fake OIDC server tests, env vars; `API.md`, `DEPLOY.md`. Off unless
   configured.
4. Mockup of the sign-in page and Account "Connected" (odc-design, provider
   brand rules), for the operator.
5. Web: "Continue with Google", the error and "connect from Account" pages,
   Account connect, `/privacy`; UI review. Then the security audit, the
   operator's Google console setup, production on.
6. Server: add and confirm an email while signed in (migration 021), D3.
7. Web: "Add an email" on Account; UI review.
8. Server and web: `email` nullable and `connected` on `/api/me`; public-vote
   casts require an `email` credential (D6). Must land before Facebook.
9. Server: Facebook start and callback, data-deletion callback and status
   page, fake Graph tests. Then web: the Facebook button; UI review; console
   setup; Live.
10. If D4 option 1: the "show my name" switch.

## Consequences

- Most people sign in with one press. Gmail and Workspace people land in the
  same account whether they use Google or the link, keeping their confirmed
  votes. Others with an existing account must connect once.
- One person can still hold several accounts (an email account, a separate
  Facebook account); confirmed counts stay "one per account", never "one per
  human" (ADR-0046).
- Pulse now trusts Google for authoritative addresses, including the owner's:
  whoever controls the owner's Google account is the owner. It always
  controlled the mailbox, so this widens nothing.
- In-app browsers (Instagram, Facebook Messenger) often refuse Google sign-in;
  the emailed link stays on the page as the fallback.

### Documents reconciled

None is edited in this PR (the brief limits it to this file). Later PRs owe:

- **ADR-0033**: decision 3 ("a kind is the level word") is amended by
  decision 4; not edited, ADRs are a dated record.
- **ADR-0048**: "sign in with email to vote" and the `/trust` copy hold under
  D6 option 1; under option 2 they change. Not edited.
- **`apps/pulse/API.md`**: new routes, `/api/me` shape, the "Identity is an
  email address and nothing stronger" paragraph (PRs 3, 6, 8, 9).
- **`apps/pulse/DEPLOY.md`**: env vars, console setup, privacy and deletion
  URLs, outbound hosts (PRs 3, 9).
- **`apps/pulse/README.md`**, **`apps/pulse/CLAUDE.md`** ("email magic-link
  identity" pillar, `src/identity/` layout), **`apps/pulse-web/CLAUDE.md`** if
  it names sign-in as email-only (PRs 3, 5).
- **`docs/plans/pulse.md`**: P8 records provider credentials and that slice 2
  is still open (PR 2).
- **`/trust` copy** in `apps/pulse-web` (PR 5, and PR 8 under D6).
- **Issue #547**: scope Google then Facebook here; Apple, Microsoft, GitHub
  later. **`memory/pulse.md`**: at merge, on master.

## Charter check

**Pulse is charter-exempt** (`apps/pulse/CLAUDE.md`). The two boundaries that
survive: no reads or writes into `services/`, `contracts/` or `tools/`
(honoured: Pulse's own tables and code only), and no copy claiming more than is
built (ADR-0039; honoured: nothing here touches counting copy, and D6 keeps
"Verified voter" true).
