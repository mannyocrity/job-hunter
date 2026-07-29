"""Pydantic response models — the API's public shape, kept separate from the ORM models."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict


JobState = Literal["interested", "applied", "rejected", "hidden"]


class JobStatusOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    job_id: int
    state: JobState
    notes: str | None
    updated_at: datetime


class JobStatusIn(BaseModel):
    state: JobState
    notes: str | None = None


class JobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    source: str
    source_job_id: str
    title: str
    company: str
    location: str | None
    remote: bool
    url: str
    description: str | None
    salary_min: int | None
    salary_max: int | None
    posted_at: datetime | None
    first_seen_at: datetime
    status: JobStatusOut | None = None