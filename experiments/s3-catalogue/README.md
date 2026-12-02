# S3 catalogue experiment

This standalone TypeScript experiment provides a public static catalogue and a protected administration API. Public browsing reads generated static assets and a JSON snapshot; catalogue edits, history and restores use an API. It is separate from the Rails application and the Aurora proposal. The Terraform root under `infra/s3-catalogue` describes a possible AWS deployment, but this experiment has not deployed AWS resources.

## Run locally

Requirements: Docker Compose and Node.js 24 or newer with npm. Host builds also
need `zip`. On Linux, install Playwright's browser system libraries once with
`cd experiments/s3-catalogue && npx playwright install --with-deps chromium`.
The browser test target downloads Chromium automatically unless
`PLAYWRIGHT_CHROMIUM_EXECUTABLE` selects an existing installation. From the repository root:

```sh
make experiment-up
```

This builds and starts the local services, seeds the S3 adapter from the checked-in fixture when the catalogue is empty, and serves the site at <http://localhost:3000>. The fixture has 75 books, four collections and 74 memberships. Sign in at the Admin link with username `admin` and password `catalogue-local-only`. These credentials and the local identity issuer are development fixtures; do not reuse them outside this environment.

To run checks from the repository root:

```sh
make experiment-test
make experiment-e2e
```

`experiment-test` runs `npm ci`, the TypeScript/build step, unit tests and integration tests. `experiment-e2e` runs the Playwright browser suite against the local services. To stop the services:

```sh
make experiment-down
```

The direct package equivalents, run from `experiments/s3-catalogue`, are `npm ci && npm run build`, `npm run dev`, `npm test`, and `npm run test:e2e`. `npm run dev` starts the application only; it needs a reachable S3-compatible service (or PostgreSQL when `CATALOG_STORE=postgres`), a seeded catalogue and the configured local identity issuer. For the complete setup, use Compose.

Compose exposes the app on `localhost:3000`, local identity on `localhost:4001`, Moto S3 on `localhost:5005`, and PostgreSQL on `localhost:55432`. It supplies test-only AWS-shaped credentials to Moto; no AWS account credentials are used. The default store is Moto-backed S3. To exercise PostgreSQL instead, set `CATALOG_STORE=postgres` for the Compose commands, for example `CATALOG_STORE=postgres make experiment-up`.

## Behaviour and recovery

The normalized PostgreSQL tables are authoritative when that adapter is selected; a JSON snapshot and version history support the common adapter contract and export/transfer workflow. Local schema creation is automatic for convenience and is not a production migration strategy. The S3 adapter stores the canonical snapshot as a versioned object and uses conditional writes. Snapshot exports stringify existing record IDs without changing their values.

All edits share one catalogue revision. A stale `If-Match` produces HTTP 409; the admin form keeps the user's attempted values so they can review and reapply against the latest revision. Restoring a historical version commits it as a new revision rather than rewinding the revision sequence. A referenced record cannot be deleted: first remove it from every collection, then delete it.

PostgreSQL data lives in the named `postgres-data` volume and survives `make experiment-down` / `make experiment-up`. Moto's object state is in memory and resets when Compose removes/recreates that service; a restart of only the application while Moto remains running preserves it. Re-seeding initializes an empty catalogue and does not overwrite existing data.

## AWS infrastructure validation

See [`../../infra/s3-catalogue/README.md`](../../infra/s3-catalogue/README.md) for the optional Terraform design and validation commands. Native Terraform mock tests validate the planned resource graph, not AWS service behavior or a deployment. Local Moto tests do not prove IAM policy conditions or CloudFront behavior. Custom hostname setup is deferred; the initial design uses the generated CloudFront hostname and a managed Cognito domain.

## Operator recovery and publishing

For recovery from invalid current JSON, retrieve its quoted ETag with
`aws s3api head-object`, identify a known-good version using version history,
and run `S3_BUCKET=... npx tsx scripts/recover.ts VERSION_ID '"CURRENT_ETAG"'`.
If the current object is absent, use `--missing` instead of an ETag. This tool
validates the historical snapshot and writes a new revision conditionally; it
fails if another writer changed the object. It requires operator credentials,
not a browser token. Ordinary admin restore expects a valid current snapshot.

Build and deploy assets with `npm run build`, followed by
`ASSETS_BUCKET=... sh scripts/deploy-assets.sh` after a reviewed AWS apply.
The script preserves Terraform-owned `config.json`. JS and CSS filenames are
content-hashed and immutable; HTML is revalidated. Snapshot JSON is uncached.
