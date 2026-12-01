require_relative "bootstrap"
RuntimeBootstrap.configure!
exec("bundle", "exec", "puma", "-C", "config/puma.rb")
