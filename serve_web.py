"""Run the local web interface. For public deployment, use the WSGI factory."""
import argparse
import os
import signal
import socket
import sys
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from types import FrameType
from socketserver import ThreadingMixIn
from wsgiref.simple_server import WSGIServer, WSGIRequestHandler

from steam_price_polisher.web_app import create_app
from steam_price_polisher.version import __version__
from steam_price_polisher.event_log import configure_event_logging, emit, error_metadata


class RequestErrorStream:
    """Replace wsgiref's raw exception dump with one metadata-only event."""
    reported = False

    def write(self, text: str) -> None:
        if text.strip() and not self.reported:
            self.reported = True
            error = sys.exception()
            emit("server_request_failed", **(error_metadata(error) if error else {}))

    def writelines(self, lines: list[str]) -> None:
        for line in lines:
            self.write(line)

    def flush(self) -> None:
        pass


class QuietHandler(WSGIRequestHandler):
    def get_stderr(self) -> RequestErrorStream:
        return RequestErrorStream()

    def setup(self) -> None:
        self.request.settimeout(10)
        super().setup()

    def log_message(self, format: str, *args: object) -> None:
        pass


class PreviewStopped(Exception):
    """Leave the serving loop without invoking shutdown() on its own thread."""


class PreviewServer(ThreadingMixIn, WSGIServer):
    # Windows SO_REUSEADDR permits a second listener to steal requests.
    allow_reuse_address = sys.platform != "win32"
    allow_reuse_port = False
    daemon_threads = True

    def __init__(self, address: tuple[str, int], parent_alive: Callable[[], bool]) -> None:
        self.parent_alive = parent_alive
        self.stop_requested = False
        self.stop_reason = "normal"
        super().__init__(address, QuietHandler)

    def server_bind(self) -> None:
        if sys.platform == "win32":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def service_actions(self) -> None:
        if self.stop_requested:
            raise PreviewStopped()
        if not self.parent_alive():
            self.stop_reason = "parent_exited"
            raise PreviewStopped()

    def handle_error(self, request: socket.socket | tuple[bytes, socket.socket],
                     client_address: tuple[str, int]) -> None:
        # socketserver's default would print the client address and raw traceback.
        error = sys.exception()
        assert error is not None
        event = ("client_connection_closed" if isinstance(error, (
            TimeoutError, ConnectionResetError, ConnectionAbortedError, BrokenPipeError,
        )) else "server_request_failed")
        emit(event, **error_metadata(error))


@contextmanager
def watch_parent() -> Iterator[Callable[[], bool]]:
    """A terminal's shell may exit without forwarding Ctrl+C to Python."""
    parent_pid = os.getppid()
    if sys.platform != "win32":
        yield lambda: os.getppid() == parent_pid
        return

    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    # Hold the original process handle so PID reuse cannot hide a dead parent.
    handle = kernel.OpenProcess(0x00100000, False, parent_pid)  # SYNCHRONIZE only
    if not handle:
        raise OSError("Cannot monitor the launching process; start from a persistent terminal.")
    try:
        yield lambda: kernel.WaitForSingleObject(handle, 0) == 258  # WAIT_TIMEOUT: still alive
    finally:
        kernel.CloseHandle(handle)


@contextmanager
def stop_signals(server: PreviewServer) -> Iterator[None]:
    def request_stop(signum: int, frame: FrameType | None) -> None:
        server.stop_requested = True
        server.stop_reason = signal.Signals(signum).name.lower()

    previous = {}
    try:
        for name in ("SIGINT", "SIGTERM", "SIGBREAK"):
            signum = getattr(signal, name, None)
            if signum is not None:
                previous[signum] = signal.signal(signum, request_stop)
        yield
    finally:
        for signum, handler in previous.items():
            signal.signal(signum, handler)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765, help="Loopback port (default: 8765)")
    args = parser.parse_args(argv)
    if not 0 <= args.port <= 65535:
        parser.error("port must be between 0 and 65535")
    configure_event_logging()
    try:
        with watch_parent() as parent_alive:
            # Acquire the port before creating a worker or announcing success.
            with PreviewServer(("127.0.0.1", args.port), parent_alive) as server:
                origin = f"http://127.0.0.1:{server.server_port}"
                server.set_app(create_app(origin=origin))
                with stop_signals(server):
                    print(f"Steam Currency Comparer v{__version__}: {origin} (PID {os.getpid()})", flush=True)
                    emit("server_started", port=server.server_port)
                    try:
                        server.serve_forever(poll_interval=0.2)
                    except PreviewStopped:
                        pass
                    except KeyboardInterrupt:
                        server.stop_reason = "keyboard_interrupt"
            emit("server_stopped", port=server.server_port, reason=server.stop_reason)
        print("Steam Currency Comparer stopped; listener closed.", flush=True)
        return 0
    except OSError as exc:
        emit("server_start_failed", port=args.port, **error_metadata(exc))
        print(f"Could not start the preview on port {args.port}. "
              "Check for an existing listener and local socket permissions.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
