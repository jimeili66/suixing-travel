"""Initial relational schema for itinerary, account and audit records."""
from alembic import op
from backend.app.database import Base

revision = '0001'
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    Base.metadata.create_all(bind=op.get_bind())


def downgrade():
    raise RuntimeError('Destructive downgrade is disabled; restore a verified database backup instead.')
