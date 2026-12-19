"""Session-level manual review and inference provenance."""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "sessions", sa.Column("scenario", sa.String(16), nullable=False, server_default="routine")
    )
    op.add_column(
        "sessions",
        sa.Column("allergy_status", sa.String(16), nullable=False, server_default="unchecked"),
    )
    op.add_column(
        "sessions", sa.Column("context_version", sa.Integer(), nullable=False, server_default="0")
    )
    op.add_column("clips", sa.Column("model_version", sa.String(64)))
    op.add_column("clips", sa.Column("inference_ms", sa.Integer()))


def downgrade():
    op.drop_column("clips", "inference_ms")
    op.drop_column("clips", "model_version")
    op.drop_column("sessions", "context_version")
    op.drop_column("sessions", "allergy_status")
    op.drop_column("sessions", "scenario")
