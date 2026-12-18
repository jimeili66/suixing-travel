"""Keep logistics independent of itinerary revisions."""
from alembic import op
from backend.app.database import TripOrganizer

revision = '0002'
down_revision = '0001'


def upgrade():
    TripOrganizer.__table__.create(bind=op.get_bind(), checkfirst=True)


def downgrade():
    raise RuntimeError('Restore from backup to avoid losing travel records.')
