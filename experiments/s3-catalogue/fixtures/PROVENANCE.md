# Catalogue fixture provenance

Source: https://churchill-library.com/, captured 2026-11-30T13:53:22Z.
Original export: commit fc2ccef1d723308d3a7077022f0583467ad5e4f6 in
`tmp/churchill-library.json` on `codex/export-library-json` (PR #4).

The experiment normalizes the public export into schema version 1. Numeric IDs
become strings retaining the same values; redundant display-name copies on books
become references to owner, author and genre records. Collection order and book
membership order are preserved. Null descriptions become empty strings. A stable
initial revision UUID is derived from source URL and scrape timestamp.

Counts: 75 books, 3 owners, 38 authors, 13 genres, 4 collections, 74 memberships.
No user accounts, password hashes, access tokens, credentials or database-only
timestamps are included. This fixture is a historical snapshot, not a live sync.
