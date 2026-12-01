terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.42.0"
    }
  }
}
variable "region" {
  type    = string
  default = "us-east-1"
}
variable "environment" {
  type    = string
  default = "production"
}
provider "aws" {
  region = var.region
  default_tags {
    tags = { Application = "churchill-library", Environment = var.environment, ManagedBy = "terraform" }
  }
}
resource "aws_ecr_repository" "app" {
  name                 = "churchill-${var.environment}"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = false
  image_scanning_configuration { scan_on_push = true }
  encryption_configuration { encryption_type = "AES256" }
}
# Do not automatically expire images: rollback digests must remain available.
resource "aws_secretsmanager_secret" "app" {
  name                    = "churchill-${var.environment}/application"
  description             = "JSON: username, password, secret_key_base; populated outside Terraform"
  recovery_window_in_days = 30
}
output "repository_url" { value = aws_ecr_repository.app.repository_url }
output "app_secret_arn" { value = aws_secretsmanager_secret.app.arn }
