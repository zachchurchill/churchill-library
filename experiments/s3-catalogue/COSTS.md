# Cost estimate

## Planning range

Budget approximately **US$1–3 per month**, with a **US$5/month planning cap before tax**, for the complete proposed AWS catalogue at low traffic. This estimate assumes fewer than 1,000 site visits/month, up to 10,000 public requests, 1 GB of public transfer, no more than 1,000 administrative API calls, and one to five administrators. It is a planning estimate, not a quote or a billing guarantee.

The estimate assumes an existing Route 53 hosted zone when a custom domain is eventually configured; do not add a second hosted-zone charge if the project already has one. The initial design uses AWS-generated CloudFront and Cognito managed-domain names, so it does not require a new hosted zone or ACM certificate. No free credits are assumed. Cognito's ongoing free allowance (10,000 monthly active users) and CloudFront's ongoing allowances (1 TB transfer and 10 million requests per month) may cover much of this usage, but the budget does not depend on credits or temporary promotions.

## Main cost drivers

- S3 snapshot storage, requests and retained versions; the AWS lifecycle expires historical versions after 90 days while preserving the current catalogue.
- CloudFront public delivery and data transfer. Low request/transfer assumptions are within the ongoing allowance described above in eligible regions and account configurations.
- Cognito Essentials users, Lambda invocations/duration, API Gateway requests, and CloudWatch log ingestion/storage/alarms. At the stated traffic, these are expected to remain small; actual usage and region-specific pricing determine the bill.
- Local Compose/Moto/PostgreSQL have no AWS service charges; they use the developer machine's resources.

## Basis and limits

Use AWS's current regional pricing pages for [Amazon S3](https://aws.amazon.com/s3/pricing/), [CloudFront](https://aws.amazon.com/cloudfront/pricing/), [Cognito](https://aws.amazon.com/cognito/pricing/), [Lambda](https://aws.amazon.com/lambda/pricing/), [API Gateway](https://aws.amazon.com/api-gateway/pricing/), and [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/). These services are pay-as-you-go and prices/allowance eligibility can change. The estimate excludes one-time engineering and operational labor, taxes, unusual egress, support plans, and any separately billed DNS zone if one must be created. Re-estimate using the selected AWS region and measured traffic before production launch.
