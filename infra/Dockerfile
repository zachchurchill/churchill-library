# syntax=docker/dockerfile:1
FROM ruby:3.3.4-slim AS build
WORKDIR /rails
ENV BUNDLE_WITHOUT="development:test" BUNDLE_DEPLOYMENT="1" RAILS_ENV="production"
COPY . .
RUN apt-get update && apt-get install --no-install-recommends -y build-essential libpq-dev libcurl4-openssl-dev cmake git curl ca-certificates && \
    bundle install && \
    SECRET_KEY_BASE_DUMMY=1 bundle exec rails assets:precompile && \
    curl --fail --silent --show-error https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem -o infra/runtime/rds-ca-bundle.pem && \
    rm -rf /var/lib/apt/lists/* /usr/local/bundle/cache

FROM build AS test
ENV BUNDLE_WITHOUT="" RAILS_ENV="test"
RUN bundle install

FROM ruby:3.3.4-slim AS runtime
WORKDIR /rails
RUN apt-get update && apt-get install --no-install-recommends -y libpq5 libcurl4 libstdc++6 ca-certificates && rm -rf /var/lib/apt/lists/* && useradd --uid 10001 --create-home rails
ENV BUNDLE_WITHOUT="development:test" BUNDLE_DEPLOYMENT="1" RAILS_ENV="production" BOOTSNAP_CACHE_DIR="/tmp/bootsnap" PIDFILE="/tmp/server.pid"
COPY --from=build /usr/local/bundle /usr/local/bundle
COPY --from=build --chown=rails:rails /rails /rails
USER rails

FROM runtime AS maintenance
ENTRYPOINT ["bundle", "exec", "aws_lambda_ric"]
CMD ["infra/runtime/maintenance.handler"]

FROM runtime AS web
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
ENV RAILS_SERVE_STATIC_FILES="true" WEB_CONCURRENCY="0" RAILS_MAX_THREADS="1" AWS_LWA_PORT="3000" AWS_LWA_READINESS_CHECK_PATH="/up"
EXPOSE 3000
ENTRYPOINT ["bundle", "exec", "ruby", "infra/runtime/web.rb"]
