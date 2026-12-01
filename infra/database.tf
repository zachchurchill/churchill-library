resource "aws_db_subnet_group" "app" {
  name       = local.name
  subnet_ids = aws_subnet.private[*].id
}
resource "aws_rds_cluster_parameter_group" "app" {
  name_prefix = "${local.name}-"
  family      = "aurora-postgresql16"
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  lifecycle { create_before_destroy = true }
}
resource "aws_cloudwatch_log_group" "database" {
  name              = "/aws/rds/cluster/${local.name}/postgresql"
  retention_in_days = 14
}
resource "aws_rds_cluster" "app" {
  cluster_identifier              = local.name
  engine                          = "aurora-postgresql"
  engine_mode                     = "provisioned"
  engine_version                  = var.database_engine_version
  database_name                   = "churchill_library"
  master_username                 = "churchill_admin"
  manage_master_user_password     = true
  storage_encrypted               = true
  db_subnet_group_name            = aws_db_subnet_group.app.name
  db_cluster_parameter_group_name = aws_rds_cluster_parameter_group.app.name
  vpc_security_group_ids          = [aws_security_group.database.id]
  backup_retention_period         = 7
  preferred_backup_window         = "04:00-05:00"
  preferred_maintenance_window    = "sun:06:00-sun:07:00"
  copy_tags_to_snapshot           = true
  deletion_protection             = var.deletion_protection
  skip_final_snapshot             = false
  final_snapshot_identifier       = "${local.name}-final"
  enabled_cloudwatch_logs_exports = ["postgresql"]
  serverlessv2_scaling_configuration {
    min_capacity             = var.database_min_acu
    max_capacity             = var.database_max_acu
    seconds_until_auto_pause = var.database_min_acu == 0 ? 900 : null
  }
  depends_on = [aws_cloudwatch_log_group.database]
}
resource "aws_rds_cluster_instance" "writer" {
  identifier                 = "${local.name}-writer"
  cluster_identifier         = aws_rds_cluster.app.id
  instance_class             = "db.serverless"
  engine                     = aws_rds_cluster.app.engine
  engine_version             = aws_rds_cluster.app.engine_version
  db_subnet_group_name       = aws_db_subnet_group.app.name
  publicly_accessible        = false
  auto_minor_version_upgrade = true
}
