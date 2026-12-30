"""Stateless, per-application browser identity for comparison admission only."""

import hmac
import re
import secrets


class BrowserSessions:
    def __init__(self, *, secure: bool, port: int) -> None:
        # Local previews on different ports share the browser's cookie jar.
        self.name = ("__Host-" if secure else "") + f"polisher-session-{port}"
        self._attributes = "Path=/; HttpOnly; SameSite=Strict" + ("; Secure" if secure else "")
        self._key = secrets.token_bytes(32)

    def _signature(self, owner: str) -> str:
        return hmac.digest(self._key, owner.encode("ascii"), "sha256").hex()

    def issue(self) -> str:
        owner = secrets.token_urlsafe(32)
        return f"{self.name}={owner}.{self._signature(owner)}; {self._attributes}"

    def owner(self, cookie_header: str) -> str | None:
        # Accept exactly one unquoted value in the format we issue. Ignore
        # unrelated cookies, including any with their own encoding conventions.
        prefix = self.name + "="
        values = [part.strip()[len(prefix):] for part in cookie_header.split(";") if part.strip().startswith(prefix)]
        if len(values) != 1:
            return None
        match = re.fullmatch(r"([A-Za-z0-9_-]{43})\.([0-9a-f]{64})", values[0])
        if not match or not hmac.compare_digest(self._signature(match[1]), match[2]):
            return None
        return match[1]
