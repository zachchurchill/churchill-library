# The Churchill Library

Ruby on Rails application for the Churchill Library.

The standalone [S3 catalogue experiment](experiments/s3-catalogue/README.md)
provides a static public site, authenticated TypeScript API, interchangeable S3
and PostgreSQL adapters, and a local Docker Compose verification workflow.

## Hosting

This application is hosted using Heroku and available at
[https://library.churchill.com](https://library.zachurchill.com/)
.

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
