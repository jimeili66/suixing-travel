from alembic import context
from sqlalchemy import create_engine
from backend.app.database import Base

config = context.config
connection = config.attributes.get('connection')
if connection is not None:
    context.configure(connection=connection, target_metadata=Base.metadata, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()
else:
    import os
    engine = create_engine(os.environ.get('DATABASE_URL', config.get_main_option('sqlalchemy.url')))
    with engine.connect() as conn:
        context.configure(connection=conn, target_metadata=Base.metadata, render_as_batch=True)
        with context.begin_transaction():
            context.run_migrations()
