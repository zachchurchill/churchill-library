locals {
  functions = {
    web         = { image = var.web_image_uri, timeout = 28, concurrency = 5 }
    maintenance = { image = var.maintenance_image_uri, timeout = 300, concurrency = 1 }
  }
}
resource "aws_cloudwatch_log_group" "lambda" {
  for_each          = local.functions
  name              = "/aws/lambda/${local.name}-${each.key}"
  retention_in_days = 14
}
resource "aws_iam_role" "lambda" {
  for_each    = local.functions
  name_prefix = "${local.name}-${each.key}-"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}
resource "aws_iam_role_policy" "lambda" {
  for_each = local.functions
  role     = aws_iam_role.lambda[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.lambda[each.key].arn}:*"
      },
      {
        # Lambda's Hyperplane ENI lifecycle requires these EC2 actions.
        Effect   = "Allow"
        Action   = ["ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces", "ec2:DescribeSubnets", "ec2:DeleteNetworkInterface", "ec2:AssignPrivateIpAddresses", "ec2:UnassignPrivateIpAddresses"]
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = each.key == "maintenance" ? [var.app_secret_arn, aws_rds_cluster.app.master_user_secret[0].secret_arn] : [var.app_secret_arn]
      }
    ]
  })
}
resource "aws_lambda_function" "app" {
  for_each                       = local.functions
  function_name                  = "${local.name}-${each.key}"
  package_type                   = "Image"
  image_uri                      = each.value.image
  architectures                  = ["x86_64"]
  role                           = aws_iam_role.lambda[each.key].arn
  memory_size                    = 1024
  timeout                        = each.value.timeout
  reserved_concurrent_executions = each.value.concurrency
  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.lambda.id]
  }
  environment {
    variables = merge({
      RAILS_ENV                    = "production"
      RAILS_SERVE_STATIC_FILES     = "true"
      ENABLE_EMBEDDINGS            = "false"
      WEB_CONCURRENCY              = "0"
      RAILS_MAX_THREADS            = "1"
      PIDFILE                      = "/tmp/server.pid"
      BOOTSNAP_CACHE_DIR           = "/tmp/bootsnap"
      APP_SECRET_ARN               = var.app_secret_arn
      DB_HOST                      = aws_rds_cluster.app.endpoint
      DB_NAME                      = aws_rds_cluster.app.database_name
      PGSSLROOTCERT                = "/rails/infra/runtime/rds-ca-bundle.pem"
      AWS_LWA_READINESS_CHECK_PATH = "/up"
      AWS_LWA_PORT                 = "3000"
    }, each.key == "maintenance" ? { ADMIN_SECRET_ARN = aws_rds_cluster.app.master_user_secret[0].secret_arn } : {})
  }
  depends_on = [aws_iam_role_policy.lambda, aws_vpc_endpoint.secrets, aws_rds_cluster_instance.writer]
}
