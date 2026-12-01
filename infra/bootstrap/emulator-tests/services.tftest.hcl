# Applies only to the Moto emulator. Never point this provider at AWS.
provider "aws" {
  region                      = "us-east-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  allowed_account_ids         = ["123456789012"]
  endpoints {
    ecr            = "http://127.0.0.1:5005"
    secretsmanager = "http://127.0.0.1:5005"
    sts            = "http://127.0.0.1:5005"
  }
}
run "local_services" {
  command = apply
  variables { environment = "local-test" }
  assert {
    condition     = aws_ecr_repository.app.name == "churchill-local-test" && aws_secretsmanager_secret.app.name == "churchill-local-test/application"
    error_message = "Real provider requests to Moto must create the bootstrap services."
  }
}
