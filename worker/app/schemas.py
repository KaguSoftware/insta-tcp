"""The JSON shapes in CONTRACT.md. Python names are snake_case, the wire is camelCase."""

from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field
from pydantic.alias_generators import to_camel

JobStatus = Literal[
    "queued", "downloading", "transcribing", "done", "error", "cancelled"
]
Translation = Literal["none", "queued", "running", "done", "error"]
ModelName = Literal["transcribe", "translate"]
Lang = Literal["original", "english"]
TextLang = Literal["original", "english", "screen"]
Note = Annotated[str, Field(max_length=5000)]


class Wire(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class ApiError(Wire):
    code: str
    message: str
    hint: str


class Job(Wire):
    id: str
    kind: Literal["instagram", "youtube", "file"]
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
    folder_id: str | None = None
    pinned_at: str | None = None
    used_at: str | None = None
    note: str | None = None
    screen: Translation = "none"
    screen_progress: float | None = None
    screen_error: ApiError | None = None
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
    screen: list[Segment] | None = None


class CreateJobs(Wire):
    urls: list[str] = Field(min_length=1, max_length=50)
    again: bool = False
    folder_id: str | None = None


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


def tidy(value: object) -> object:
    return " ".join(value.split()) if isinstance(value, str) else value


FolderName = Annotated[str, BeforeValidator(tidy), Field(min_length=1, max_length=60)]


class Folder(Wire):
    id: str
    name: str
    parent_id: str | None = None


class FolderList(Wire):
    folders: list[Folder]


class CreateFolder(Wire):
    name: FolderName
    parent_id: str | None = None


class ChangeFolder(Wire):
    """Only what is sent changes: a parent of null means the top level."""

    name: FolderName | None = None
    parent_id: str | None = None


class PutInFolder(Wire):
    folder_id: str | None


class Stats(Wire):
    transcripts: int
    seconds: float
    last_week: int
    running: int
    unsorted: int = 0
    folders: dict[str, int] = {}


class MarkJob(Wire):
    """Only what is sent changes."""

    pinned: bool | None = None
    used: bool | None = None
    note: Note | None = None


class Batch(Wire):
    ids: list[str] = Field(min_length=1, max_length=1000)
    action: Literal["folder", "used", "delete", "restore"]
    folder_id: str | None = None
    used: bool | None = None


class Changed(Wire):
    jobs: list[Job]


class Selection(Wire):
    """Either ids or folder_id is sent; a folder_id of null means in no folder."""

    ids: list[str] | None = Field(None, min_length=1, max_length=1000)
    folder_id: str | None = None
    inside: bool = False
    used: bool | None = None


class SelectionText(Wire):
    text: str
    count: int


class Bundle(Wire):
    path: str


class NewHighlight(Wire):
    lang: TextLang
    segment: int = Field(ge=0)
    start: int = Field(ge=0)
    end_segment: int = Field(ge=0)
    end: int = Field(ge=0)
    text: str = Field(min_length=1, max_length=20000)
    note: Note | None = None


class Highlight(NewHighlight):
    id: str
    job_id: str
    created_at: str


class FoundHighlight(Highlight):
    title: str | None = None
    author: str | None = None


class HighlightList(Wire):
    highlights: list[FoundHighlight]
    total: int


class ChangeHighlight(Wire):
    note: Note | None


class Models(Wire):
    transcribe: str
    translate: str


class Health(Wire):
    ok: bool
    version: str
    yt_dlp_version: str
    model: Models
