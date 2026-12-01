# Small-traffic monthly estimate

Estimate dated **2026-12-01**, USD, **us-east-1**, 730 hours/month. The selected
configuration keeps Aurora warm at 0.5 ACU and lets Lambda scale to zero. Budget
**about $62/month before tax**, or **$65–70/month with modest headroom** for short
database scaling bursts and usage variation. This is an estimate, not a spend
cap; the 2-ACU maximum and API throttles limit rates, not cumulative charges.

Assume 10,000 HTTP/Lambda requests per month (including static assets), roughly
1,000 brief visits, 1 GB Lambda memory and 300 ms average billed duration, with a
2-second sensitivity case for cold starts. Assume 10 GB of database storage,
one million storage I/Os, two GB of retained ECR image layers, 0.2 GB monthly log
ingestion and 0.1 GB log retention, three standard alarms, 10,000 secret reads,
and less than 1 GB of outbound data. No free-tier allowance, credits, committed
discounts, or shared-account free data transfer allowance is assumed.

| Component | Calculation / allowance | Monthly USD |
| --- | --- | ---: |
| Aurora Standard serverless compute | 0.5 ACU × 730 hours × $0.12/ACU-hour | $43.80 |
| Secrets Manager interface endpoint | 2 AZs × 730 hours × $0.01/AZ-hour | $14.60 |
| Aurora storage | 10 GB × $0.10/GB-month | $1.00 |
| Aurora I/O | 1 million × $0.20/million | $0.20 |
| Two secrets + reads | 2 × $0.40 + $0.05/10,000 calls | $0.85 |
| Lambda requests + duration | 10,000 × (1 GB × 0.3 sec × $0.0000166667 + $0.20/million) | $0.05 |
| HTTP API | 10,000 × $1.00/million | $0.01 |
| ECR private storage | 2 GB × $0.10/GB-month | $0.20 |
| CloudWatch | 0.2 GB ingestion × $0.50 + 0.1 GB retention × $0.03 + 3 alarms × $0.10 | $0.40 |
| Transfer, endpoint data processing, S3 state/locking | Small usage allowance | $0.25 |
| Optional existing Route 53 zone + small DNS query volume | $0.50 zone + query allowance | $0.51 |
| **Illustrative total, including DNS** | Rounded line items | **$61.87** |

The database and endpoint alone cost **$58.40/month even at zero visits**.
Lambda at a 2-second average instead of 300 ms is about $0.34/month, changing
the total by roughly $0.28. If the database averages an extra 0.5 ACU for ten
hours of bursts, add $0.60. If it stays at the configured 2-ACU ceiling all
month, compute alone is $175.20; request throttling does not prevent that.

Bursty usage therefore saves application-compute costs, but it does not remove
the chosen warm-database floor. Pausing Aurora would save most of the $43.80
compute floor only while actually paused, at the previously discussed resume
latency. That is not the selected default. A single-AZ endpoint could save
$7.30/month but would reduce endpoint availability and is not this setup.

Aurora automated backup storage up to the active cluster's database size is
included; extra retained snapshots, especially final snapshots after deletion,
cost extra. Regional ACM certificates used by API Gateway have no additional
certificate charge. Domain registration/renewal, paid support, CI/build
minutes, old image accumulation, custom KMS keys, WAF, extra monitoring, data
migration, and additional environments are excluded. The existing hosted-zone
charge may already be paid elsewhere and should not be counted twice. Set an
AWS Budget notification outside this stack and review actual usage after the
first week.

Rate sources (verify again before deployment):

- [Aurora pricing](https://aws.amazon.com/rds/aurora/pricing/)
- [PrivateLink pricing](https://aws.amazon.com/privatelink/pricing/)
- [Secrets Manager pricing](https://aws.amazon.com/secrets-manager/pricing/)
- [Lambda pricing](https://aws.amazon.com/lambda/pricing/)
- [API Gateway pricing](https://aws.amazon.com/api-gateway/pricing/)
- [ECR pricing](https://aws.amazon.com/ecr/pricing/)
- [CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/)
- [Route 53 pricing](https://aws.amazon.com/route53/pricing/)

## Lower-cost container alternatives

ECR is an image registry, not a container runtime. Store the Rails image there;
run it with a pinned pgvector/PostgreSQL image on a host. On one host, a private
Docker bridge lets Rails address `db:5432` without exposing PostgreSQL on a host
port. This traffic stays on the machine. An EC2 VPC, subnet, security group and
internet gateway have no hourly provisioning fee. A directly attached public
IP permits image pulls and secrets retrieval without NAT or interface endpoints.
Only a TLS reverse proxy publishes 443 (and 80 for ACME/redirects); Rails and
PostgreSQL ports stay unpublished. Avoid building images on a 2 GB host.

| Architecture, same small workload | Approximate USD/month | Main tradeoff |
| --- | ---: | --- |
| Lambda + warm Aurora, as implemented | $62; budget $65–70 | Managed database/backups, possible Lambda cold starts |
| One EC2 `t3a.small` (2 GB), Rails + PostgreSQL containers | $21–25 | Always warm; operator owns database/OS maintenance and recovery |
| One Lightsail 2 GB Linux IPv4 bundle, colocated containers | $14–18 | Simplest low bill; same host/database ownership and limited capacity |
| ECS/Fargate with a PostgreSQL task | Not recommended here | Durable database storage, task recovery and networking add complexity/cost; task-local storage is ephemeral |

The EC2 illustration is $0.0188/hour × 730 = $13.72 compute, $3.65 public IPv4,
20 GB gp3 EBS × $0.08 = $1.60, plus roughly $2–6 for encrypted off-host backups,
ECR images, logs, secrets, and optional DNS. A separate persistent data volume
survives container replacement; never put the only database copy in a writable
container layer. The Lightsail base bundle is $12/month and includes 2 GB RAM,
60 GB SSD, IPv4 and 3 TB transfer, with an allowance for backups and monitoring
bringing it to the range above. Snapshot usage and retained history affect both
estimates. CPU credits can add cost on an unlimited burstable EC2 instance;
standard credit mode bounds that bill but can throttle sustained workloads.

For the stated tiny, bursty library, colocating containers is economically
reasonable if you accept maintenance and a single-host outage. It does not scale
to zero: stopping the host makes the website unavailable. It does avoid request
cold starts. Budget memory for Rails, PostgreSQL, the reverse proxy and the OS;
2 GB is a starting point to load-test, not a capacity guarantee. Keep image
builds in CI, set container memory limits/log rotation, enable IMDSv2 on EC2,
use SSM instead of inbound SSH, and allow only HTTPS/ACME through the firewall.

Use encrypted persistent volumes and scheduled database-aware backups to S3
with retention and restore drills. Ordinary host snapshots are crash-consistent
unless coordinated with PostgreSQL; they do not automatically provide Aurora's
managed point-in-time recovery. For PITR, configure base backups plus WAL
archiving (for example pgBackRest) and monitor backup freshness. Neither one
host nor one Aurora writer has a hot application standby. These alternatives
are comparisons; the Terraform root in this directory implements Lambda/Aurora.

Additional sources: [EC2 T3/T3a rates](https://aws.amazon.com/ec2/instance-types/t3/),
[EBS pricing](https://aws.amazon.com/ebs/pricing/),
[IPv4 pricing](https://aws.amazon.com/vpc/pricing/),
[Lightsail bundles](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-bundles.html).
