mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012", arn = "arn:aws:iam::123456789012:user/test", user_id = "test" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws", dns_suffix = "amazonaws.com" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/catalogue-api" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:us-east-1:123456789012:log-group:catalogue-test" }
  }
  mock_resource "aws_cloudfront_distribution" {
    defaults = { arn = "arn:aws:cloudfront::123456789012:distribution/EXAMPLE123", domain_name = "catalogue.example.test" }
  }
  mock_resource "aws_cognito_user_pool" {
    defaults = { id = "us-east-1_Example123", arn = "arn:aws:cognito-idp:us-east-1:123456789012:userpool/us-east-1_Example123" }
  }
  mock_resource "aws_cognito_user_pool_client" {
    defaults = { id = "exampleclient123" }
  }
  mock_resource "aws_lambda_function" {
    defaults = { invoke_arn = "arn:aws:apigateway:us-east-1:lambda:path/2015-03-31/functions/arn:aws:lambda:us-east-1:123456789012:function:catalogue/invocations" }
  }
  mock_resource "aws_apigatewayv2_api" {
    defaults = { api_endpoint = "https://example.execute-api.us-east-1.amazonaws.com", execution_arn = "arn:aws:execute-api:us-east-1:123456789012:example" }
  }
  override_resource {
    target = aws_s3_bucket.assets
    values = { id = "catalogue-assets-test", arn = "arn:aws:s3:::catalogue-assets-test", bucket_regional_domain_name = "catalogue-assets-test.s3.us-east-1.amazonaws.com" }
  }
  override_resource {
    target = aws_s3_bucket.catalogue
    values = { id = "catalogue-snapshots-test", arn = "arn:aws:s3:::catalogue-snapshots-test", bucket_regional_domain_name = "catalogue-snapshots-test.s3.us-east-1.amazonaws.com" }
  }
}

variables {
  lambda_zip_path = "tests/fixtures/api.zip"
}

run "secure_static_and_administrative_paths" {
  command = apply
  assert {
    condition = alltrue([
      for settings in aws_s3_bucket_public_access_block.private :
      settings.block_public_acls && settings.block_public_policy && settings.ignore_public_acls && settings.restrict_public_buckets
    ]) && alltrue([for settings in aws_s3_bucket_versioning.private : settings.versioning_configuration[0].status == "Enabled"])
    error_message = "Both buckets must remain private and versioned."
  }
  assert {
    condition = alltrue([
      for settings in aws_s3_bucket_server_side_encryption_configuration.private :
      one(settings.rule).apply_server_side_encryption_by_default[0].sse_algorithm == "AES256"
    ]) && !aws_s3_bucket.catalogue.force_destroy && !aws_s3_bucket.assets.force_destroy
    error_message = "Encrypt storage without dedicated-key fees and protect nonempty buckets from forced deletion."
  }
  assert {
    condition = (
      jsondecode(aws_s3_bucket_policy.catalogue.policy).Statement[0].Action == "s3:GetObject" &&
      jsondecode(aws_s3_bucket_policy.catalogue.policy).Statement[0].Resource == "arn:aws:s3:::catalogue-snapshots-test/catalogue.json" &&
      jsondecode(aws_s3_bucket_policy.catalogue.policy).Statement[0].Condition.StringEquals["AWS:SourceArn"] == aws_cloudfront_distribution.site.arn &&
      jsondecode(aws_s3_bucket_policy.catalogue.policy).Statement[1].Effect == "Deny" &&
      jsondecode(aws_s3_bucket_policy.catalogue.policy).Statement[1].Condition.Null["s3:if-match"] == "true" &&
      jsondecode(aws_s3_bucket_policy.catalogue.policy).Statement[1].Condition.Null["s3:if-none-match"] == "true"
    )
    error_message = "Only the current public catalogue may be read by this distribution, and unconditional snapshot overwrites must be denied."
  }
  assert {
    condition = (
      aws_cloudfront_cache_policy.uncached.min_ttl == 0 && aws_cloudfront_cache_policy.uncached.max_ttl == 0 &&
      length(aws_cloudfront_distribution.site.ordered_cache_behavior) == 2 &&
      aws_cloudfront_distribution.site.ordered_cache_behavior[0].path_pattern == "/catalogue.json" &&
      aws_cloudfront_distribution.site.ordered_cache_behavior[0].target_origin_id == "catalogue" &&
      aws_cloudfront_distribution.site.ordered_cache_behavior[0].cache_policy_id == aws_cloudfront_cache_policy.uncached.id &&
      aws_cloudfront_distribution.site.ordered_cache_behavior[1].path_pattern == "/config.json" &&
      aws_cloudfront_distribution.site.ordered_cache_behavior[1].cache_policy_id == aws_cloudfront_cache_policy.uncached.id &&
      aws_cloudfront_origin_access_control.site.signing_behavior == "always"
    )
    error_message = "Public catalogue and runtime configuration must be fresh; signed OAC must protect the S3 origins."
  }
  assert {
    condition = (
      aws_cognito_user_pool.admin.user_pool_tier == "ESSENTIALS" &&
      aws_cognito_user_pool.admin.admin_create_user_config[0].allow_admin_create_user_only &&
      aws_cognito_user_pool.admin.mfa_configuration == "ON" &&
      aws_cognito_user_pool.admin.software_token_mfa_configuration[0].enabled &&
      !aws_cognito_user_pool_client.admin.generate_secret &&
      toset(aws_cognito_user_pool_client.admin.allowed_oauth_flows) == toset(["code"]) &&
      toset(aws_cognito_user_pool_client.admin.callback_urls) == toset(["https://catalogue.example.test/"])
    )
    error_message = "Use explicit administrators, TOTP MFA and a public authorization-code client with the real site callback."
  }
  assert {
    condition = alltrue([
      for route in aws_apigatewayv2_route.admin :
      route.authorization_type == "JWT" && toset(route.authorization_scopes) == toset(["catalogue/write"])
    ]) && length(aws_apigatewayv2_route.admin) == 4
    error_message = "Every administrative route must require a scoped access token."
  }
  assert {
    condition = (
      length(aws_lambda_function.api.vpc_config) == 0 &&
      aws_lambda_function.api.reserved_concurrent_executions == 3 &&
      aws_lambda_function.api.environment[0].variables["NODE_ENV"] == "production" &&
      aws_lambda_function.api.environment[0].variables["AUTH_ADMIN_GROUP"] == "catalogue-admin" &&
      aws_lambda_function.api.environment[0].variables["AUTH_ISSUER"] == "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Example123" &&
      aws_lambda_permission.api.principal == "apigateway.amazonaws.com"
    )
    error_message = "Keep Lambda outside a VPC with capped compute and production Cognito authorization."
  }
  assert {
    condition = (
      toset(jsondecode(aws_iam_role_policy.api.policy).Statement[0].Action) == toset(["s3:GetObject", "s3:PutObject", "s3:GetObjectVersion"]) &&
      jsondecode(aws_iam_role_policy.api.policy).Statement[0].Resource == "arn:aws:s3:::catalogue-snapshots-test/catalogue.json" &&
      jsondecode(aws_iam_role_policy.api.policy).Statement[1].Condition.StringEquals["s3:prefix"] == "catalogue.json" &&
      !strcontains(aws_iam_role_policy.api.policy, "DeleteObject") &&
      !strcontains(aws_iam_role_policy.api.policy, "catalogue-assets-test")
    )
    error_message = "API may manage only catalogue versions, not site assets or historical-version deletion."
  }
  assert {
    condition = (
      output.public_config.auth.issuer == "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Example123" &&
      endswith(output.public_config.auth.authorizationEndpoint, "/oauth2/authorize") &&
      endswith(output.public_config.auth.tokenEndpoint, "/oauth2/token") &&
      output.public_config.auth.authorizationEndpoint != "${output.public_config.auth.issuer}/oauth2/authorize" &&
      aws_s3_object.config.cache_control == "no-store"
    )
    error_message = "Cognito signing issuer and managed-login OAuth endpoints must be distinct public configuration."
  }
}

run "reject_short_history" {
  command = plan
  variables { snapshot_retention_days = 1 }
  expect_failures = [var.snapshot_retention_days]
}

run "reject_invalid_environment" {
  command = plan
  variables { environment = "Production/Unsafe" }
  expect_failures = [var.environment]
}

run "reject_missing_deployment_artifact" {
  command = plan
  variables { lambda_zip_path = "tests/fixtures/missing.zip" }
  expect_failures = [var.lambda_zip_path]
}
