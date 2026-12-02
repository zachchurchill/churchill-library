resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 14
}

resource "aws_iam_role" "api" {
  name_prefix = "${local.name}-"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "api" {
  role = aws_iam_role.api.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "CurrentSnapshotAndRestore", Effect = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:GetObjectVersion"]
        Resource = "${aws_s3_bucket.catalogue.arn}/${local.catalogue_key}"
      },
      {
        Sid       = "CatalogueHistoryOnly", Effect = "Allow", Action = "s3:ListBucketVersions"
        Resource  = aws_s3_bucket.catalogue.arn
        Condition = { StringEquals = { "s3:prefix" = local.catalogue_key } }
      },
      {
        Sid      = "PrivateOperationalLogs", Effect = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.api.arn}:*"
      }
    ]
  })
}

resource "aws_lambda_function" "api" {
  function_name                  = local.name
  role                           = aws_iam_role.api.arn
  runtime                        = "nodejs24.x"
  handler                        = "index.handler"
  architectures                  = ["arm64"]
  filename                       = var.lambda_zip_path
  source_code_hash               = try(filebase64sha256(var.lambda_zip_path), null)
  memory_size                    = 256
  timeout                        = 15
  reserved_concurrent_executions = 3
  environment {
    variables = {
      NODE_ENV         = "production"
      CATALOG_STORE    = "s3"
      S3_BUCKET        = aws_s3_bucket.catalogue.id
      S3_KEY           = local.catalogue_key
      AUTH_ISSUER      = local.issuer
      AUTH_CLIENT_ID   = aws_cognito_user_pool_client.admin.id
      AUTH_SCOPE       = "catalogue/write"
      AUTH_ADMIN_GROUP = aws_cognito_user_group.admin.name
    }
  }
  depends_on = [aws_iam_role_policy.api, aws_s3_bucket_versioning.private]
}

resource "aws_apigatewayv2_api" "admin" {
  name          = local.name
  protocol_type = "HTTP"
  cors_configuration {
    allow_origins  = [local.origin]
    allow_headers  = ["Authorization", "Content-Type", "If-Match"]
    allow_methods  = ["GET", "POST", "OPTIONS"]
    expose_headers = ["ETag"]
    max_age        = 300
  }
}

resource "aws_apigatewayv2_authorizer" "admin" {
  api_id           = aws_apigatewayv2_api.admin.id
  authorizer_type  = "JWT"
  name             = "CognitoAccessTokens"
  identity_sources = ["$request.header.Authorization"]
  jwt_configuration {
    issuer   = local.issuer
    audience = [aws_cognito_user_pool_client.admin.id]
  }
}

resource "aws_apigatewayv2_integration" "admin" {
  api_id                 = aws_apigatewayv2_api.admin.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 15000
}

resource "aws_apigatewayv2_route" "admin" {
  for_each             = toset(["GET /api/catalogue", "POST /api/commands", "GET /api/history", "POST /api/restore"])
  api_id               = aws_apigatewayv2_api.admin.id
  route_key            = each.value
  target               = "integrations/${aws_apigatewayv2_integration.admin.id}"
  authorization_type   = "JWT"
  authorizer_id        = aws_apigatewayv2_authorizer.admin.id
  authorization_scopes = ["catalogue/write"]
}

resource "aws_cloudwatch_log_group" "http" {
  name              = "/aws/apigateway/${local.name}"
  retention_in_days = 14
}

resource "aws_apigatewayv2_stage" "admin" {
  api_id      = aws_apigatewayv2_api.admin.id
  name        = "$default"
  auto_deploy = true
  default_route_settings {
    throttling_burst_limit = 5
    throttling_rate_limit  = 2
  }
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.http.arn
    format          = jsonencode({ requestId = "$context.requestId", status = "$context.status", route = "$context.routeKey", responseLength = "$context.responseLength" })
  }
}

resource "aws_lambda_permission" "api" {
  statement_id  = "AuthenticatedHttpApiOnly"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.admin.execution_arn}/*/*/api/*"
}

resource "aws_cloudwatch_metric_alarm" "api" {
  for_each            = toset(["Errors", "Throttles"])
  alarm_name          = "${local.name}-${lower(each.key)}"
  namespace           = "AWS/Lambda"
  metric_name         = each.key
  dimensions          = { FunctionName = aws_lambda_function.api.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.alarm_topic_arn == null ? [] : [var.alarm_topic_arn]
}
