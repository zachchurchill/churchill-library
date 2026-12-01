mock_provider "aws" {}
run "safe_bootstrap" {
  command = plan
  assert {
    condition     = aws_ecr_repository.app.image_tag_mutability == "IMMUTABLE" && aws_ecr_repository.app.image_scanning_configuration[0].scan_on_push && !aws_ecr_repository.app.force_delete
    error_message = "Keep immutable, scanned images and protect rollback artifacts."
  }
  assert {
    condition     = aws_secretsmanager_secret.app.recovery_window_in_days == 30
    error_message = "Secrets require a recovery window."
  }
}
