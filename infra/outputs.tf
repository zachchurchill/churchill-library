output "url" {
  value = var.domain_name == null ? aws_apigatewayv2_api.app.api_endpoint : "https://${var.domain_name}"
}
output "maintenance_function_name" {
  value = aws_lambda_function.app["maintenance"].function_name
}
output "database_endpoint" {
  value = aws_rds_cluster.app.endpoint
}
output "database_admin_secret_arn" {
  value = aws_rds_cluster.app.master_user_secret[0].secret_arn
}
