# The Churchill Library

Ruby on Rails application for the Churchill Library.

## Hosting

AWS deployment configuration, local infrastructure tests, and the deployment
runbook live in [infra/README.md](infra/README.md). Terraform does not deploy
anything as part of CI validation.

## Database Design

Postgresql is used for dev, test & production where the `compose.yml` provides the development & test databases for local development.
Use `docker compose up -d` to get the postgres services up prior to development.

```mermaid
erDiagram
  BOOKS {
    string title
  }
  OWNERS {
    string name
  }
  AUTHORS {
    string name
  }
  GENRES {
    string name
  }

  OWNERS ||--|{ BOOKS : "owns / owned by"
  AUTHORS ||--|{ BOOKS : "writes / written by"
  BOOKS }|--|{ GENRES : "categorized as / includes"
```
