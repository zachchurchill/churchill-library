require_relative "bootstrap"

# This function has no HTTP route. Invoke manually with AWS IAM authorization.
def handler(event:, context:)
  app = RuntimeBootstrap.configure!(maintenance: true)
  require_relative "../../config/environment"

  case event.fetch("action")
  when "migrate"
    require "rake"
    Rails.application.load_tasks unless Rake::Task.task_defined?("db:migrate")
    Rake::Task["db:migrate"].reenable
    Rake::Task["db:migrate"].invoke
    connection = ActiveRecord::Base.connection
    user = connection.quote_column_name(app.fetch("username"))
    password = connection.quote(app.fetch("password"))
    exists = connection.select_value("SELECT 1 FROM pg_roles WHERE rolname = #{connection.quote(app.fetch('username'))}")
    connection.execute("CREATE ROLE #{user} LOGIN") unless exists
    connection.execute("ALTER ROLE #{user} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD #{password}")
    connection.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
    database = connection.quote_column_name(ENV.fetch("DB_NAME"))
    connection.execute("GRANT CONNECT ON DATABASE #{database} TO #{user}")
    connection.execute("GRANT USAGE ON SCHEMA public TO #{user}")
    connection.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO #{user}")
    connection.execute("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO #{user}")
    connection.execute("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO #{user}")
    connection.execute("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO #{user}")
    { status: "migrated" }
  when "create_admin"
    # Input comes from an ephemeral local JSON file, never Terraform variables.
    raise "Password must be at least 16 characters" if event.fetch("password").length < 16
    user = User.find_or_initialize_by(name: event.fetch("name"))
    user.password = event.fetch("password")
    user.password_confirmation = event.fetch("password")
    user.save!
    { status: "admin_saved" }
  else
    raise ArgumentError, "Supported actions: migrate, create_admin"
  end
ensure
  ActiveRecord::Base.connection_pool.disconnect! if defined?(ActiveRecord::Base)
end
