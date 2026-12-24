"""The JSON shapes in CONTRACT.md. Python names are snake_case, the wire is camelCase."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

JobStatus = Literal[
    "queued", "downloading", "transcribing", "done", "error", "cancelled"
]
Translation = Literal["none", "queued", "running", "done", "error"]
ModelName = Literal["transcribe", "translate"]
Lang = Literal["original", "english"]


class Wire(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class ApiError(Wire):
    code: str
    message: str
    hint: str


class Job(Wire):
    id: str
    kind: Literal["instagram", "file"]
    url: str | None = None
    slides: int | None = None
    item_index: int | None = None
    item_count: int | None = None
    status: JobStatus
    progress: float | None = None
    title: str | None = None
    author: str | None = None
    caption: str | None = None
    duration: float | None = None
    has_thumbnail: bool = False
    has_audio: bool = False
    media_key: str = "0"
    language: str | None = None
    device: Literal["cuda", "cpu"] | None = None
    translation: Translation = "none"
    translation_progress: float | None = None
    error: ApiError | None = None
    created_at: str
    updated_at: str


class Word(Wire):
    start: float
    end: float
    text: str


class Segment(Wire):
    id: int
    start: float
    end: float
    text: str
    words: list[Word] = []


class Transcript(Wire):
    job_id: str
    language: str | None
    original: list[Segment]
    english: list[Segment] | None


class CreateJobs(Wire):
    urls: list[str] = Field(min_length=1, max_length=50)
    again: bool = False


class Rejected(Wire):
    url: str
    error: ApiError


class Created(Wire):
    created: list[Job]
    existing: list[Job] = []
    rejected: list[Rejected]


class JobList(Wire):
    jobs: list[Job]
    total: int


class Stats(Wire):
    transcripts: int
    seconds: float
    last_week: int
    running: int


class Models(Wire):
    transcribe: str
    translate: str


class Health(Wire):
    ok: bool
    version: str
    yt_dlp_version: str
    model: Models
