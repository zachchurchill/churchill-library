variable "region" {
  type    = string
  default = "us-east-1"
}
variable "environment" {
  type    = string
  default = "production"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,19}$", var.environment))
    error_message = "Use a short lowercase environment name."
  }
}
variable "web_image_uri" {
  type        = string
  description = "Immutable ECR digest of the Dockerfile web target, in this account and region."
  validation {
    condition     = can(regex("^[0-9]{12}\\.dkr\\.ecr\\.[a-z0-9-]+\\.amazonaws\\.com/[^@]+@sha256:[a-f0-9]{64}$", var.web_image_uri))
    error_message = "Supply an ECR image digest, not a mutable tag."
  }
}
variable "maintenance_image_uri" {
  type        = string
  description = "Immutable ECR digest of the Dockerfile maintenance target."
  validation {
    condition     = can(regex("^[0-9]{12}\\.dkr\\.ecr\\.[a-z0-9-]+\\.amazonaws\\.com/[^@]+@sha256:[a-f0-9]{64}$", var.maintenance_image_uri))
    error_message = "Supply an ECR image digest, not a mutable tag."
  }
}
variable "app_secret_arn" {
  type        = string
  description = "Existing Secrets Manager JSON: username=churchill_app, password, secret_key_base. Values never enter Terraform."
  validation {
    condition     = can(regex("^arn:aws:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:", var.app_secret_arn))
    error_message = "Supply the application secret ARN."
  }
}
variable "database_min_acu" {
  type    = number
  default = 0.5
  validation {
    condition     = contains([0, 0.5], var.database_min_acu)
    error_message = "Choose 0 (pause with resume latency) or 0.5 (warm database)."
  }
}
variable "database_max_acu" {
  type    = number
  default = 2
  validation {
    condition     = var.database_max_acu >= 1 && var.database_max_acu <= 8 && floor(var.database_max_acu * 2) == var.database_max_acu * 2
    error_message = "Maximum capacity must be 1–8 ACUs in half-ACU increments."
  }
}
variable "database_engine_version" {
  type        = string
  default     = "16.15"
  description = "Aurora PostgreSQL version supporting auto-pause and pgvector; verify regional availability before apply."
  validation {
    condition     = can(regex("^16\\.[0-9]+$", var.database_engine_version))
    error_message = "Use a supported Aurora PostgreSQL 16.x minor version matching the parameter group."
  }
}
variable "deletion_protection" {
  type    = bool
  default = true
}
variable "alarm_topic_arn" {
  type        = string
  default     = null
  description = "Optional existing SNS topic for operational alarms."
}
variable "domain_name" {
  type        = string
  default     = null
  description = "Optional custom hostname; requires hosted_zone_id."
}
variable "hosted_zone_id" {
  type    = string
  default = null
  validation {
    condition     = (var.domain_name == null) == (var.hosted_zone_id == null)
    error_message = "Set domain_name and hosted_zone_id together."
  }
}
