resource "aws_s3_bucket" "assets" {
  bucket_prefix = "${local.name}-assets-"
  force_destroy = false
}

resource "aws_s3_bucket" "catalogue" {
  bucket_prefix = "${local.name}-catalogue-"
  force_destroy = false
  lifecycle {
    prevent_destroy = true
  }
}

locals {
  buckets = { assets = aws_s3_bucket.assets.id, catalogue = aws_s3_bucket.catalogue.id }
}

resource "aws_s3_bucket_public_access_block" "private" {
  for_each                = local.buckets
  bucket                  = each.value
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "private" {
  for_each = local.buckets
  bucket   = each.value
  rule { object_ownership = "BucketOwnerEnforced" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "private" {
  for_each = local.buckets
  bucket   = each.value
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

resource "aws_s3_bucket_versioning" "private" {
  for_each = local.buckets
  bucket   = each.value
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_lifecycle_configuration" "catalogue" {
  bucket     = aws_s3_bucket.catalogue.id
  depends_on = [aws_s3_bucket_versioning.private]
  rule {
    id     = "retain-historical-snapshots"
    status = "Enabled"
    filter { prefix = local.catalogue_key }
    noncurrent_version_expiration { noncurrent_days = var.snapshot_retention_days }
    abort_incomplete_multipart_upload { days_after_initiation = 1 }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "assets" {
  bucket     = aws_s3_bucket.assets.id
  depends_on = [aws_s3_bucket_versioning.private]
  rule {
    id     = "retain-previous-assets"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration { noncurrent_days = 30 }
    abort_incomplete_multipart_upload { days_after_initiation = 1 }
  }
}

resource "aws_s3_bucket_policy" "assets" {
  bucket = aws_s3_bucket.assets.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "CloudFrontCurrentAssetsOnly", Effect = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject", Resource = "${aws_s3_bucket.assets.arn}/*"
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.site.arn } }
      },
      {
        Sid       = "RequireTLS", Effect = "Deny", Principal = "*", Action = "s3:*"
        Resource  = [aws_s3_bucket.assets.arn, "${aws_s3_bucket.assets.arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      }
    ]
  })
  depends_on = [aws_s3_bucket_public_access_block.private]
}

resource "aws_s3_bucket_policy" "catalogue" {
  bucket = aws_s3_bucket.catalogue.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "CloudFrontCurrentCatalogueOnly", Effect = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject", Resource = "${aws_s3_bucket.catalogue.arn}/${local.catalogue_key}"
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.site.arn } }
      },
      {
        # Both absent => unconditional writes denied, including operator mistakes.
        # Initial seed uses If-None-Match:*; edits/restores use If-Match.
        Sid       = "RequireConditionalSnapshotWrite", Effect = "Deny", Principal = "*"
        Action    = "s3:PutObject", Resource = "${aws_s3_bucket.catalogue.arn}/${local.catalogue_key}"
        Condition = { Null = { "s3:if-match" = "true", "s3:if-none-match" = "true" } }
      },
      {
        Sid       = "RequireTLS", Effect = "Deny", Principal = "*", Action = "s3:*"
        Resource  = [aws_s3_bucket.catalogue.arn, "${aws_s3_bucket.catalogue.arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      }
    ]
  })
  depends_on = [aws_s3_bucket_public_access_block.private]
}

# Only public configuration is stored in Terraform/state and served statically.
resource "aws_s3_object" "config" {
  bucket        = aws_s3_bucket.assets.id
  key           = "config.json"
  content       = jsonencode(local.public_config)
  content_type  = "application/json"
  cache_control = "no-store"
  depends_on    = [aws_s3_bucket_server_side_encryption_configuration.private]
}
