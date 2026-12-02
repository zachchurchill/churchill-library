# Decisions and known deviations

## Architecture

- This is an isolated static TypeScript catalogue experiment. It does not replace or migrate the Rails application, and does not change the earlier Aurora proposal (including PR 5).
- Public pages use static files and public catalogue JSON. The administrative API is separate; identity data and operator audit events are not part of the public snapshot.
- A single catalogue revision is the write boundary. Editors send its ETag; stale writes return 409 and the browser preserves the submitted form for recovery. A restore is a fresh conditional write and creates a new revision.
- Existing exported IDs are represented as strings with their original values. PostgreSQL uses text keys, keeping adapter and export representations aligned.
- PostgreSQL uses normalized relational tables as its source of truth, with JSON snapshots/version history for adapter parity and recovery. Schema creation at startup is a local experiment convenience; production PostgreSQL would require managed migrations.
- S3 is the default local adapter. Moto is an emulator, not an AWS service; its in-memory state is lost when the Moto container is recreated. PostgreSQL's named Compose volume persists through `make experiment-down`.

## Identity and authorization

Local sign-in uses a development-only identity issuer that signs RS256 access tokens and publishes its JWKS. The application runs the same signature, issuer, client, expiry, access-token, scope and administrator-group checks used by the production path. The local issuer accepts authorization-code + PKCE S256 and is disabled in production/Lambda. Compose's local account is `admin` / `catalogue-local-only`.

The deployment design uses Cognito authorization-code flow with browser PKCE, access-token scope `catalogue/write`, `catalogue-admin` group membership and required TOTP MFA. Cognito configuration and actual AWS login/MFA behavior are not exercised by local tests.

## Known compromises and validation limits

- Local S3 tests exercise conditional-write behavior against Moto. They do not prove AWS IAM conditional-write enforcement, CloudFront origin access/cache behavior, Cognito managed login, or propagation. Terraform mock tests validate configuration shape/resource relationships, not an AWS deployment.
- The initial site uses the CloudFront generated hostname and Cognito managed domain. Custom hostname and Route 53/ACM setup are deferred.
- The local adapter's automatic PostgreSQL DDL is convenient for repeatable experiments but is not a substitute for a migration process on a managed database.
- Historical retention in the AWS design defaults to 90 days; local Moto history has no equivalent lifecycle enforcement.
- No AWS infrastructure was deployed as part of this work.
