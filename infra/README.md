# AWS deployment

This is deployment source and local validation, not a deployed environment.
The two Terraform roots are `bootstrap/` (ECR and application secret metadata)
and this directory (network, database, functions, HTTP API, DNS, monitoring).
Use separate state keys for them. Neither CI job has AWS credentials or applies
resources to AWS.

The [small-traffic monthly estimate](COSTS.md) is approximately **$62/month**,
with a suggested $65–70 budget before tax for the selected warm-database mode.

## Architecture and cost tradeoffs

HTTPS → API Gateway HTTP API → Rails/Puma container on Lambda → private Aurora
PostgreSQL Serverless v2. One writer, no read replicas, proxy, load balancer,
Redis, NAT gateway, or continuously running application containers. Lambda has
zero provisioned concurrency, 1 GB memory, one Puma thread, a five-invocation
concurrency cap and API throttling. Existing PostgreSQL relationships,
transactions, authentication and migrations remain supported. pgvector stays
for schema compatibility; external embedding jobs are disabled in AWS CRUD mode.

The selected default is **0.5 minimum / 2 maximum ACUs**. Lambda scales to zero,
but the database stays warm for fast database connections. Setting
`database_min_acu = 0` opts into pause after 15 idle minutes and approximately
15 seconds of database resume latency. It does not meet a low-latency first-hit
requirement. Even with a warm database, Ruby/Lambda cold starts remain possible;
measure p50/p95/p99 on deployment. There are no keep-warm timers. If measured cold
starts are unacceptable, budget for provisioned concurrency rather than promise
zero idle cost and zero latency simultaneously.

The idle bill is not zero: Aurora capacity/storage/backups, two Secrets Manager
interface endpoint ENIs (one per AZ), secrets, image storage and logs cost money.
The two-AZ endpoint avoids a single endpoint-AZ failure; it costs less than a NAT
gateway for this no-internet workload, but is material for a tiny site. The
single database writer has no hot standby; AWS can recover it but failover is
slower than a multi-instance cluster. Use the AWS calculator for your region and
traffic; no fixed price estimate is embedded here. DynamoDB could reduce the
database floor but requires redesigning Active Record queries and transactions.
SQLite on Lambda's ephemeral disk or a shared EFS file is not a durable,
concurrent relational database solution for this app.

## Security and persistence

- Two private subnets with no internet/default route. PostgreSQL accepts only
  the functions' security group on 5432. Secrets Manager accepts that group on
  443 through private DNS endpoints. No public database or function URL.
- Only API Gateway has a resource-based web invoke grant. Maintenance is
  IAM-invoked only; it has no HTTP integration.
- RDS manages the administrator password. The web role can read only the
  application secret, and uses a PostgreSQL role with CRUD/sequence privileges,
  without schema or administrator permissions. Maintenance alone can read the
  RDS administrator secret. TLS verifies the RDS hostname against the AWS CA.
- Secret **values** never appear in Terraform inputs/state or Docker build
  arguments. Fetch at runtime using SDK signing and the execution role. AWS
  managed encryption keys avoid unnecessary dedicated-key fees. If you use a
  customer-managed key, add narrowly scoped KMS decrypt grants and key policy.
- Encrypted database, seven-day PITR, deletion protection, required final
  snapshot, immutable/scanned ECR images, 14-day application/access logs, Lambda
  error/throttle alarms and a database-capacity alarm. Supply `alarm_topic_arn`
  to deliver alerts; otherwise alarms are visible only in CloudWatch.
- No persistent uploads, background workers, or WebSockets are implemented.
  The current app doesn't use them. Add S3, a durable queue, or an appropriate
  realtime service before enabling those features. Cookies remain HTTPS-only;
  proxy SSL handling is enabled on Lambda. Dynamic pages are not edge-cached
  because they include sessions and CSRF tokens.

## Local checks (no AWS account)

Use Terraform 1.17.2, Python 3.11+, Docker, and the committed provider locks:

```sh
terraform fmt -check -recursive infra
for root in infra infra/bootstrap; do
  terraform -chdir="$root" init -backend=false -input=false -lockfile=readonly
  terraform -chdir="$root" validate
  terraform -chdir="$root" test
done
python -m venv /tmp/churchill-moto
/tmp/churchill-moto/bin/pip install -r infra/requirements-test.txt
/tmp/churchill-moto/bin/moto_server -H 127.0.0.1 -p 5005
# In another terminal:
terraform -chdir=infra/bootstrap test -test-directory=emulator-tests
```

Native Terraform mock tests cover the full plan, safety defaults, opt-in pause
and invalid inputs. Moto exercises real AWS provider CRUD calls for ECR and
Secrets Manager and Terraform's cleanup. It is intentionally limited to these
supported services: it does not simulate Aurora availability, IAM enforcement,
VPC networking, Lambda cold starts or image deployment. CI also builds both
Lambda image targets and runs the serial Rails suite against local pgvector.
Review a real AWS plan, engine availability, service quotas, image scanning,
TLS/login/CRUD behavior and backup recovery before cutover.

## Deployment runbook (operator actions; not run by CI)

1. Authenticate with a short-lived AWS SSO/deployment role. Choose one account,
   environment and region; ECR, secrets, Lambda and RDS must match. Verify Aurora
   PostgreSQL 16.15 (or a newer compatible 16.x release) and `db.serverless` are
   offered in that region. Request Lambda concurrency quota if necessary: the
   functions reserve six concurrent executions and AWS normally requires 100
   remaining unreserved. This can exceed a new account's initial quota.
2. Use an existing **private, versioned** S3 state bucket. Restrict IAM to each
   state object and its `.tflock` object; enable encryption and TLS-only access.
   Copy `backend.hcl.example` to a local file and supply the real bucket, region
   and keys. Use `churchill/production/bootstrap.tfstate` for `bootstrap/` and
   `churchill/production/application.tfstate` for the app. Do not commit local
   backend configuration or local state. Initialize each root with
   `terraform init -backend-config=/absolute/path/to/its.backend.hcl`.
3. Plan/review/apply `infra/bootstrap`. Record `repository_url` and
   `app_secret_arn`. Populate the application secret through Secrets Manager
   outside Terraform with JSON keys `username` (`churchill_app`), a random
   database `password` (at least 32 characters), and a stable random
   `secret_key_base` (128 hex characters). Use a secure file or console, never
   shell history, `tfvars`, or a secret version Terraform resource. Preserve
   `secret_key_base` across releases so login cookies remain valid.
4. Build and push both targets with unique release tags. For example, after
   setting `AWS_REGION`, `ECR_REPOSITORY` (the repository URL) and `RELEASE`:

   ```sh
   aws ecr get-login-password --region "$AWS_REGION" |
     docker login --username AWS --password-stdin "${ECR_REPOSITORY%%/*}"
   docker buildx build --platform linux/amd64 --provenance=false --target web \
     -f infra/Dockerfile -t "$ECR_REPOSITORY:web-$RELEASE" --push .
   docker buildx build --platform linux/amd64 --provenance=false --target maintenance \
     -f infra/Dockerfile -t "$ECR_REPOSITORY:maintenance-$RELEASE" --push .
   ```

   Resolve tags with `aws ecr describe-images`; put the resulting full
   `repository@sha256:...` URIs into `web_image_uri` and `maintenance_image_uri`.
   Lambda requires a single-architecture image rather than an attestation index.
   Keep previous digests for rollback; immutable tags cannot be reused.
5. Copy `terraform.tfvars.example` locally, set the two digests and secret ARN,
   and retain 0.5 minimum ACU. Optional DNS requires `domain_name` and
   `hosted_zone_id` together. ACM validates DNS in the selected region. Initially
   leave DNS unset and test the generated HTTPS API URL. A protected preview
   hostname can be used during cutover. The default gateway hostname stays public.
6. Plan/review/apply `infra`. This creates a **fresh database**; it does not
   restore the previous hosting database or the JSON snapshot from PR #4.
   Invoke the IAM-only maintenance function to apply migrations and grant the
   application role before serving traffic:

   ```sh
   aws lambda invoke --function-name churchill-production-maintenance \
     --cli-binary-format raw-in-base64-out --payload '{"action":"migrate"}' \
     /tmp/churchill-migration-result.json
   ```

   Inspect both `FunctionError` and the JSON response; HTTP 200 alone does not
   prove success. No function runs migrations during web cold starts.
7. Create the first librarian through maintenance action `create_admin` with
   `name` and a password of at least 16 characters. Pass the JSON using
   `--payload fileb:///secure/temporary/admin.json`, inspect the result, and
   remove the temporary file. This creates or updates that named user's
   password. The maintenance invoke role is a privileged operator role.
8. Import existing library data separately and verify all counts/relationships,
   login, filters, book and collection CRUD, and static assets. Only then switch
   DNS. Data import is deliberately not an infrastructure apply side effect.
   Use backward-compatible migrations and previous image digests for rollback;
   application rollback does not undo database migrations.

Rotate application credentials by updating the secret, invoking `migrate` to
change the database password, then rolling out fresh web environments. Schedule
a maintenance window: warm containers cache credentials until restarted. RDS
admin rotation is managed by RDS. To destroy intentionally, disable deletion
protection in a reviewed apply first. Final snapshot names are stable; rename or
archive a previous `${name}-final` snapshot before destroying another cluster
with the same environment name. Destroy the application before bootstrap;
ECR must be emptied explicitly, and secret deletion has a 30-day recovery window.

References: [Aurora auto-pause](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-auto-pause.html),
[Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter),
[Lambda VPC networking](https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc.html),
[Terraform provider mocking](https://developer.hashicorp.com/terraform/language/tests/mocking),
[Moto](https://docs.getmoto.org/en/latest/docs/server_mode.html).
The engine default is based on the current
[Aurora PostgreSQL release calendar](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraPostgreSQLReleaseNotes/aurorapostgresql-release-calendar.html);
recheck availability in the target region before deployment.
