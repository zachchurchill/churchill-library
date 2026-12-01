terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.42.0"
    }
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Application = "churchill-library", Environment = var.environment, ManagedBy = "terraform" }
  }
}

data "aws_availability_zones" "available" { state = "available" }

locals {
  name = "churchill-${var.environment}"
  azs  = slice(data.aws_availability_zones.available.names, 0, 2)
}
