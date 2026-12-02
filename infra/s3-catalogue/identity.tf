resource "aws_cognito_user_pool" "admin" {
  name                     = local.name
  user_pool_tier           = "ESSENTIALS"
  deletion_protection      = "ACTIVE"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  mfa_configuration        = "ON"
  software_token_mfa_configuration { enabled = true }
  username_configuration { case_sensitive = false }
  admin_create_user_config { allow_admin_create_user_only = true }
  password_policy {
    minimum_length                   = 14
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 3
  }
  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
}

resource "aws_cognito_resource_server" "catalogue" {
  user_pool_id = aws_cognito_user_pool.admin.id
  identifier   = "catalogue"
  name         = "Catalogue administration"
  scope {
    scope_name        = "write"
    scope_description = "Perform authenticated catalogue administration"
  }
}

resource "aws_cognito_user_pool_client" "admin" {
  name                                 = "${local.name}-browser"
  user_pool_id                         = aws_cognito_user_pool.admin.id
  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "catalogue/write"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = ["${local.origin}/"]
  logout_urls                          = ["${local.origin}/"]
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true
  access_token_validity                = 15
  id_token_validity                    = 15
  refresh_token_validity               = 1
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
  depends_on = [aws_cognito_resource_server.catalogue]
}

resource "aws_cognito_user_pool_domain" "admin" {
  domain                = "${local.name}-${data.aws_caller_identity.current.account_id}"
  user_pool_id          = aws_cognito_user_pool.admin.id
  managed_login_version = 1
}

resource "aws_cognito_user_group" "admin" {
  user_pool_id = aws_cognito_user_pool.admin.id
  name         = "catalogue-admin"
  description  = "Explicitly assigned human administrators; API verifies this signed group claim"
}
