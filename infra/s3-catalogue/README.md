# S3 catalogue infrastructure

This standalone Terraform root provisions the experimental static catalogue and
administrative API. It is separate from the Aurora proposal and does not modify
the existing Rails deployment. Nothing is deployed by validation or CI.

## Resources and boundaries

- Two private S3 buckets with ownership enforcement, SSE-S3 encryption, blocked
  public access and versioning. The canonical `catalogue.json` contains public
  catalogue fields only; credentials and operator audit records stay elsewhere.
- CloudFront serves static assets through signed origin access control. Only the
  exact current catalogue object is readable from the catalogue bucket. Historical
  versions require administrator API authorization. Catalogue and public
  `config.json` responses bypass CDN caching. S3 origins do not use public website
  hosting. No application compute runs during public browsing.
- Native Node.js 24 Lambda runs outside a VPC with 256 MB memory, a 15-second
  timeout, zero provisioned concurrency and three reserved concurrent executions.
  There is no database, NAT, ECR registry, private endpoint or always-on compute.
- API Gateway has four explicit administrative routes, all requiring Cognito JWT
  access-token scopes. Backend code also verifies JWT signatures and admin group
  membership. CORS allows only the deployed static-site origin and exposes ETag.
- Cognito Essentials has public signup disabled, TOTP MFA required, an explicit
  administrator group, a public client with authorization-code flow, and the site
  root callback. The browser implements S256 PKCE. Cognito has no client-level
  Terraform setting that forces PKCE independently of the browser flow.
- The API can read/write the exact catalogue key and read its historical versions.
  It has no version-delete or asset-write permissions. A bucket policy denies
  unconditional writes even for operators: seed with `If-None-Match: *`; edit or
  restore with `If-Match`. Restores upload a new validated revision rather than
  copying/deleting the current object. Snapshot versions expire after 90 days by
  default; current data does not expire.
- Application/access logs are private, retain 14 days, and omit request bodies and
  bearer tokens. Two Lambda error/throttle alarms support an optional existing
  SNS topic; without it, alarms are visible in CloudWatch without delivery.

## Validate without AWS

First build the application artifact from `experiments/s3-catalogue` using
`npm ci && npm run build`. Then from this directory:

```sh
terraform init -backend=false -input=false -lockfile=readonly
terraform fmt -check -recursive .
terraform validate
terraform test
```

Tests use a tiny fixture zip and mock every AWS provider operation. They verify
the resource graph, storage policy, authorization configuration, callback URLs,
runtime isolation, current-data cache rules and invalid inputs. They do not
simulate IAM enforcement, Cognito managed login or CloudFront propagation. Local
application tests exercise signed tokens and S3 conditional-write behavior
against Moto separately. Before any production cutover, test the actual AWS
login/MFA, denial cases, conditional writes, CDN freshness and recovery.

## Operator deployment steps (not performed by CI)

1. Use short-lived AWS SSO credentials and an existing private, versioned state
   bucket. Copy `backend.hcl.example` to a local `*.backend.hcl` file; restrict
   access to its state key and native S3 `.tflock` key. Initialize with
   `terraform init -backend-config=/absolute/path/to/your.backend.hcl`.
2. Build the real application zip, copy `terraform.tfvars.example` locally and
   review a plan. The app artifact must exist before planning. Do not point
   `lambda_zip_path` at the Terraform test fixture for an AWS apply.
3. Apply only after reviewing the plan. Terraform publishes public `config.json`;
   it does not publish catalogue data or static build assets. Deploy the built
   frontend with its documented deploy script and exclude `config.json` from any
   `sync --delete` operation, because Terraform owns that object. The site root
   uses the CloudFront domain; custom-domain/Route 53 cutover is deferred to a
   later deployment decision. Non-exported CloudFront TLS certificates are
   provided by AWS.
4. Create a user explicitly through the Cognito console or CLI and assign it to
   the output `admin_group`. No passwords are Terraform inputs or state. The
   administrator completes the temporary-password challenge and TOTP enrollment
   at first sign-in. Keep recovery email access and account-recovery procedures
   available. Cognito's OAuth authorize/token endpoints use its managed-login
   domain, while its JWT issuer/JWKS use the separate `cognito-idp` endpoint;
   the generated public config includes both.
5. Seed the canonical catalogue using the operator CLI's safe initialize command
   and the output bucket/key. The API role cannot erase history. Verify public
   counts and collection memberships after import before publishing a link.
6. Verify the generated HTTPS site, login, MFA, CRUD, conflict responses and
   history restore. Restrict production deployments to reviewed build artifacts;
   application rollback uses a prior frontend/API artifact, while data recovery
   is a new conditional catalogue commit.

The native Lambda reservation of three executions can require a concurrency
quota increase in a new AWS account, since AWS also reserves unallocated capacity.
Deployment roles need permissions beyond the runtime role to create resources,
upload assets, invoke invalidations, and provision users; CI has no such role.

## Intentional safeguards and limitations

The catalogue bucket has Terraform `prevent_destroy`; both buckets have
`force_destroy=false`. Cognito also has deletion protection. Intentional teardown
requires a reviewed protection change, export of data, and explicit cleanup of
versions. A forced Terraform destroy must not be used as routine cleanup.

The initial experiment uses the CloudFront-assigned hostname and Cognito's
managed domain rather than Route 53/custom ACM configuration. Public browsing
remains static; the separately hosted administrative API has cold starts. JWTs
are short-lived but already-issued tokens can remain valid until expiry after
local sign-out or group removal. Runtime group authorization does not constitute
instant revocation; use an operational deny/revocation mechanism if required.

References: [S3 conditional-write policies](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes-enforce.html),
[CloudFront OAC](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html),
[HTTP API JWT authorizers](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html),
[Cognito authorization code and PKCE](https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html).
