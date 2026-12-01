mock_provider "aws" {
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/test-execution" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:us-east-1:123456789012:log-group:test" }
  }
  mock_resource "aws_apigatewayv2_api" {
    defaults = { execution_arn = "arn:aws:execute-api:us-east-1:123456789012:abc123", api_endpoint = "https://abc123.execute-api.us-east-1.amazonaws.com" }
  }
  mock_resource "aws_lambda_function" {
    defaults = { invoke_arn = "arn:aws:apigateway:us-east-1:lambda:path/2015-03-31/functions/arn:aws:lambda:us-east-1:123456789012:function:test/invocations" }
  }
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-1a", "us-east-1b"] }
  }
  mock_resource "aws_rds_cluster" {
    defaults = {
      endpoint           = "test.cluster.us-east-1.rds.amazonaws.com"
      master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:admin-abcdef", secret_status = "active", kms_key_id = "test" }]
    }
  }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111"
      domain_validation_options = [{
        domain_name          = "churchill-library.com", resource_record_name = "_test.churchill-library.com",
        resource_record_type = "CNAME", resource_record_value = "_test.acm-validations.aws."
      }]
    }
  }
  mock_resource "aws_acm_certificate_validation" {
    defaults = { certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111" }
  }
}
variables {
  web_image_uri         = "123456789012.dkr.ecr.us-east-1.amazonaws.com/churchill-production@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  maintenance_image_uri = "123456789012.dkr.ecr.us-east-1.amazonaws.com/churchill-production@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  app_secret_arn        = "arn:aws:secretsmanager:us-east-1:123456789012:secret:application-abcdef"
}
run "secure_small_default" {
  command = plan
  assert {
    condition     = aws_rds_cluster.app.serverlessv2_scaling_configuration[0].min_capacity == 0.5 && aws_rds_cluster.app.serverlessv2_scaling_configuration[0].max_capacity == 2
    error_message = "Keep the smallest warm capacity and cap database growth."
  }
  assert {
    condition     = aws_rds_cluster.app.storage_encrypted && aws_rds_cluster.app.deletion_protection && !aws_rds_cluster.app.skip_final_snapshot && aws_rds_cluster.app.backup_retention_period >= 7 && !aws_rds_cluster_instance.writer.publicly_accessible
    error_message = "Database must be private, encrypted and protected by backups and deletion safeguards."
  }
  assert {
    condition     = length(aws_subnet.private) == 2 && alltrue([for s in aws_subnet.private : !s.map_public_ip_on_launch]) && length(aws_route_table.private.route) == 0
    error_message = "Private subnets must have no public/NAT routes."
  }
  assert {
    condition     = aws_lambda_function.app["web"].reserved_concurrent_executions == 5 && aws_lambda_function.app["web"].environment[0].variables["ENABLE_EMBEDDINGS"] == "false" && !contains(keys(aws_lambda_function.app["web"].environment[0].variables), "ADMIN_SECRET_ARN")
    error_message = "Cap request concurrency; CRUD runtime must not receive administrator secret or run external AI jobs."
  }
  assert {
    condition     = aws_lambda_permission.http.principal == "apigateway.amazonaws.com" && aws_apigatewayv2_stage.app.default_route_settings[0].throttling_rate_limit == 5
    error_message = "Only API Gateway may invoke the web function; throttle incoming traffic."
  }
}
run "scale_to_zero_opt_in" {
  command = plan
  variables { database_min_acu = 0 }
  assert {
    condition     = aws_rds_cluster.app.serverlessv2_scaling_configuration[0].min_capacity == 0 && aws_rds_cluster.app.serverlessv2_scaling_configuration[0].seconds_until_auto_pause == 900
    error_message = "Zero capacity must enable auto-pause."
  }
}
run "reject_unbounded_database" {
  command = plan
  variables { database_max_acu = 128 }
  expect_failures = [var.database_max_acu]
}
run "reject_mutable_image" {
  command = plan
  variables { web_image_uri = "123456789012.dkr.ecr.us-east-1.amazonaws.com/churchill-production:latest" }
  expect_failures = [var.web_image_uri]
}
run "reject_partial_dns_configuration" {
  command = plan
  variables { domain_name = "churchill-library.com" }
  expect_failures = [var.hosted_zone_id]
}
run "custom_domain_and_runtime_permissions" {
  command = apply
  variables {
    domain_name    = "churchill-library.com"
    hosted_zone_id = "Z0123456789EXAMPLE"
  }
  assert {
    condition     = length(aws_apigatewayv2_api_mapping.app) == 1 && aws_apigatewayv2_domain_name.app[0].domain_name_configuration[0].security_policy == "TLS_1_2"
    error_message = "Custom domain must be mapped to the HTTPS gateway."
  }
  assert {
    condition     = !strcontains(aws_iam_role_policy.lambda["web"].policy, "admin-abcdef") && strcontains(aws_iam_role_policy.lambda["maintenance"].policy, "admin-abcdef")
    error_message = "Only maintenance may retrieve the administrator credential."
  }
}
