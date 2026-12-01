require "json"
require "aws-sdk-secretsmanager"

module RuntimeBootstrap
  def self.configure!(maintenance: false, client: Aws::SecretsManager::Client.new)
    app = JSON.parse(client.get_secret_value(secret_id: ENV.fetch("APP_SECRET_ARN")).secret_string)
    raise "Application database username must be churchill_app" unless app.fetch("username") == "churchill_app"
    raise "secret_key_base must be at least 64 characters" if app.fetch("secret_key_base").length < 64
    credentials = if maintenance
      JSON.parse(client.get_secret_value(secret_id: ENV.fetch("ADMIN_SECRET_ARN")).secret_string)
    else
      app
    end
    ENV["SECRET_KEY_BASE"] = app.fetch("secret_key_base")
    # PG* variables avoid URL escaping errors for passwords. Verify server identity.
    ENV["PGUSER"] = credentials.fetch("username")
    ENV["PGPASSWORD"] = credentials.fetch("password")
    ENV["PGSSLMODE"] = "verify-full"
    ENV["PGCONNECT_TIMEOUT"] = "20"
    ENV["DATABASE_URL"] = "postgresql://#{ENV.fetch('DB_HOST')}/#{ENV.fetch('DB_NAME')}?pool=1&connect_timeout=20&sslmode=verify-full"
    app
  end
end
