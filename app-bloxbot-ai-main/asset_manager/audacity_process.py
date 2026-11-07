from __future__ import annotations

import ctypes
import os
import sys
import time
from pathlib import Path

GENERIC_READ = 0x80000000
GENERIC_WRITE = 0x40000000
OPEN_EXISTING = 3
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value


class AudacityPipe:
    def __init__(self) -> None:
        if os.name != "nt":
            raise RuntimeError("Audacity script-pipe integration currently supports Windows only.")
        self.kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self.to_server = self._connect(r"\\.\pipe\ToSrvPipe", GENERIC_WRITE)
        try:
            self.from_server = self._connect(r"\\.\pipe\FromSrvPipe", GENERIC_READ)
        except Exception:
            self.to_server.close()
            raise

    def _connect(self, name: str, access: int):
        wait = self.kernel32.WaitNamedPipeW
        wait.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32]
        wait.restype = ctypes.c_int
        if not wait(name, 1500):
            raise RuntimeError(
                "Audacity script pipes did not answer. Start Audacity and enable mod-script-pipe in Preferences > Modules."
            )
        create = self.kernel32.CreateFileW
        create.argtypes = [
            ctypes.c_wchar_p,
            ctypes.c_uint32,
            ctypes.c_uint32,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_uint32,
            ctypes.c_void_p,
        ]
        create.restype = ctypes.c_void_p
        handle = create(name, access, 0, None, OPEN_EXISTING, 0, None)
        if handle == INVALID_HANDLE_VALUE:
            raise ctypes.WinError(ctypes.get_last_error())
        import msvcrt

        flags = os.O_BINARY | (os.O_WRONLY if access == GENERIC_WRITE else os.O_RDONLY)
        descriptor = msvcrt.open_osfhandle(int(handle), flags)
        return os.fdopen(descriptor, "wb" if access == GENERIC_WRITE else "rb", buffering=0)

    def command(self, value: str) -> str:
        self.to_server.write((value + "\n").encode("utf-8"))
        self.to_server.flush()
        lines: list[bytes] = []
        size = 0
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            line = self.from_server.readline(65536)
            if not line:
                raise RuntimeError("Audacity closed its scripting pipe.")
            if line in {b"\n", b"\r\n"}:
                break
            size += len(line)
            if size > 256 * 1024:
                raise RuntimeError("Audacity scripting response exceeded 256 KiB.")
            lines.append(line)
        else:
            raise TimeoutError("Audacity did not respond to a scripting command within 15 seconds.")
        response = b"".join(lines).decode("utf-8", errors="replace").strip()
        if "BatchCommand finished: Failed" in response or response.startswith("Failed:"):
            raise RuntimeError(f"Audacity rejected command {value.split(':', 1)[0]}: {response[:1000]}")
        return response

    def close(self) -> None:
        self.to_server.close()
        self.from_server.close()


def quote_path(path: Path) -> str:
    return str(path.resolve()).replace('"', '\\"')


def main() -> None:
    if len(sys.argv) != 6:
        raise SystemExit("Expected: input.wav output.wav start-seconds end-seconds peak")
    source, destination = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
    start, end, peak = float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5])
    pipe = AudacityPipe()
    imported = False
    try:
        pipe.command("New:")
        pipe.command(f'Import2: Filename="{quote_path(source)}"')
        imported = True
        pipe.command(f"Select: Track=0 TrackCount=1 Start={start:.4f} End={end:.4f} Mode=Set")
        pipe.command("Trim:")
        pipe.command("SelectAll:")
        import math

        pipe.command(f"Normalize: PeakLevel={20 * math.log10(peak):.3f} RemoveDcOffset=1 ApplyGain=1")
        pipe.command(f'Export2: Filename="{quote_path(destination)}" NumChannels=2')
        if not destination.is_file():
            raise RuntimeError("Audacity reported export success but did not create the WAV file.")
    finally:
        primary_error = sys.exc_info()[0] is not None
        cleanup_error = None
        if imported:
            try:
                pipe.command("RemoveTracks:")
            except (OSError, RuntimeError, TimeoutError) as error:
                cleanup_error = error
        pipe.close()
        if cleanup_error:
            if primary_error:
                print(f"Audacity cleanup failed: {cleanup_error}", file=sys.stderr)
            else:
                raise RuntimeError(f"Audacity export succeeded but cleanup failed: {cleanup_error}") from cleanup_error


if __name__ == "__main__":
    main()
