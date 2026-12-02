terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.42.0"
    }
  }
  backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Application = "churchill-s3-catalogue", Environment = var.environment, ManagedBy = "terraform" }
  }
}

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  name          = "churchill-s3-${var.environment}"
  catalogue_key = "catalogue.json"
  origin        = "https://${aws_cloudfront_distribution.site.domain_name}"
  issuer        = "https://cognito-idp.${var.region}.amazonaws.com/${aws_cognito_user_pool.admin.id}"
  oauth_origin  = "https://${aws_cognito_user_pool_domain.admin.domain}.auth.${var.region}.amazoncognito.com"
  public_config = {
    apiBaseUrl = aws_apigatewayv2_api.admin.api_endpoint
    auth = {
      issuer                = local.issuer
      clientId              = aws_cognito_user_pool_client.admin.id
      scope                 = "catalogue/write"
      adminGroup            = "catalogue-admin"
      authorizationEndpoint = "${local.oauth_origin}/oauth2/authorize"
      tokenEndpoint         = "${local.oauth_origin}/oauth2/token"
      logoutEndpoint        = "${local.oauth_origin}/logout"
    }
  }
}
