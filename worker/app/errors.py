"""Errors shown to the user. Codes and wording rules are in CONTRACT.md."""


class AppError(Exception):
    def __init__(self, code: str, message: str, hint: str, status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.hint = hint
        self.status = status

    def as_dict(self) -> dict[str, str]:
        return {"code": self.code, "message": self.message, "hint": self.hint}


class Cancelled(Exception):
    """The user cancelled the job while it was running."""
