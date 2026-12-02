variable "region" {
  type    = string
  default = "us-east-1"
  validation {
    condition     = can(regex("^[a-z]{2}-[a-z]+-[0-9]+$", var.region))
    error_message = "Use a commercial AWS region identifier."
  }
}

variable "environment" {
  type    = string
  default = "experiment"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,12}$", var.environment))
    error_message = "Use a lowercase environment name of at most 13 characters to fit S3 bucket prefixes."
  }
}

variable "lambda_zip_path" {
  type        = string
  default     = "../../experiments/s3-catalogue/dist/api.zip"
  description = "Build with npm run build before plan/apply; relative to this Terraform root."
  validation {
    condition     = fileexists(var.lambda_zip_path)
    error_message = "Build the API zip before planning; lambda_zip_path must exist."
  }
}

variable "alarm_topic_arn" {
  type        = string
  default     = null
  description = "Optional existing SNS topic for Lambda error/throttle alarm delivery."
}

variable "snapshot_retention_days" {
  type    = number
  default = 90
  validation {
    condition     = var.snapshot_retention_days >= 30 && var.snapshot_retention_days <= 365 && floor(var.snapshot_retention_days) == var.snapshot_retention_days
    error_message = "Retain old snapshots for 30–365 whole days."
  }
}
