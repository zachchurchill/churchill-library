require "minitest/autorun"
require_relative "bootstrap"

class RuntimeBootstrapTest < Minitest::Test
  def setup
    @previous = ENV.to_h
    ENV.update("APP_SECRET_ARN" => "app", "ADMIN_SECRET_ARN" => "admin", "DB_HOST" => "database.example", "DB_NAME" => "churchill_library")
    @app = { username: "churchill_app", password: "special:@/?password", secret_key_base: "s" * 128 }
    @client = Aws::SecretsManager::Client.new(stub_responses: true)
  end

  def teardown
    ENV.replace(@previous)
  end

  def test_web_uses_only_application_secret_and_verifies_database_tls
    @client.stub_responses(:get_secret_value, secret_string: JSON.generate(@app))
    RuntimeBootstrap.configure!(client: @client)
    assert_equal "churchill_app", ENV["PGUSER"]
    assert_equal @app[:password], ENV["PGPASSWORD"]
    assert_equal "verify-full", ENV["PGSSLMODE"]
    refute_includes ENV["DATABASE_URL"], @app[:password]
    assert_equal ["app"], @client.api_requests.map { |r| r[:params][:secret_id] }
  end

  def test_maintenance_uses_separate_administrator_credentials
    @client.stub_responses(:get_secret_value, [
      { secret_string: JSON.generate(@app) },
      { secret_string: JSON.generate(username: "churchill_admin", password: "admin-password") }
    ])
    RuntimeBootstrap.configure!(maintenance: true, client: @client)
    assert_equal "churchill_admin", ENV["PGUSER"]
    assert_equal ["app", "admin"], @client.api_requests.map { |r| r[:params][:secret_id] }
  end

  def test_rejects_unexpected_database_role
    @client.stub_responses(:get_secret_value, secret_string: JSON.generate(@app.merge(username: "postgres")))
    assert_raises(RuntimeError) { RuntimeBootstrap.configure!(client: @client) }
  end
end
