"""Seed the `companies` table with the starter set of Greenhouse boards to poll.

Run manually:  python pollers/seed_companies.py   (from backend/, venv active)

Safe to rerun: upserts on the (ats_type, ats_token) unique constraint, so it
won't create duplicates if some companies are already seeded.
"""

import logging

from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.db import SessionLocal
from app.models import Company

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

COMPANIES = [
    {"name": "Stripe", "ats_type": "greenhouse", "ats_token": "stripe"},
    {"name": "Robinhood", "ats_type": "greenhouse", "ats_token": "robinhood"},
    {"name": "Affirm", "ats_type": "greenhouse", "ats_token": "affirm"},
    {"name": "Brex", "ats_type": "greenhouse", "ats_token": "brex"},
    {"name": "Chime", "ats_type": "greenhouse", "ats_token": "chime"},
]


def main() -> None:
    db = SessionLocal()
    try:
        stmt = pg_insert(Company).values(COMPANIES)
        stmt = stmt.on_conflict_do_nothing(constraint="uq_company_ats")
        result = db.execute(stmt)
        db.commit()
        logger.info(
            "seeded %d new companies (%d already present)",
            result.rowcount,
            len(COMPANIES) - result.rowcount,
        )
    finally:
        db.close()


if __name__ == "__main__":
    main()
