"""Stoke console adapter. Configuration and the trusted node certificate live beside this file."""

import asyncio
import base64
import http.client
import io
import json
import socket
import ssl
import sys
from pathlib import Path
from urllib.parse import urlencode, urlparse

import asyncvnc
from PIL import Image
from websockets.asyncio.client import connect

root = Path(__file__).resolve().parent
cfg = json.loads((root / "proxmox.json").read_text())
host = cfg["host"]
node = cfg["node"]
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
ctx.load_verify_locations(cafile=str(root / "cert.pem"))
ctx.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN


def post(path, data, cookie=None):
    conn = http.client.HTTPSConnection(host, 8006, timeout=7, context=ctx)
    conn.sock = ctx.wrap_socket(
        socket.create_connection((host, 8006), timeout=7), server_hostname=node
    )
    headers = {"Content-Type": "application/x-www-form-urlencoded"}
    if cookie:
        headers.update(cookie)
    conn.request("POST", "/api2/json/" + path, urlencode(data), headers)
    res = conn.getresponse()
    if res.status != 200:
        raise RuntimeError((path, res.status, res.reason))
    return json.loads(res.read())["data"]


class Stream(asyncio.StreamReader):
    def __init__(self, ws):
        super().__init__()
        self.ws = ws
        self.pending = bytearray()

    def write(self, data):
        self.pending.extend(data)

    async def drain(self):
        if self.pending:
            await self.ws.send(bytes(self.pending))
            self.pending.clear()

    async def readexactly(self, n):
        await self.drain()
        while len(self._buffer) < n:
            self.feed_data(await self.ws.recv())
        return await super().readexactly(n)

    async def readline(self):
        while b"\n" not in self._buffer:
            self.feed_data(await self.ws.recv())
        return await super().readline()


async def main(req):
    if req["computer"] not in ("linux", "windows"):
        raise ValueError("Unknown target")
    vm = cfg[req["computer"]]
    auth = post(
        "access/ticket", {"username": cfg["username"], "password": cfg["password"]}
    )
    cookie = {"Cookie": "PVEAuthCookie=" + auth["ticket"]}
    path = f"nodes/{node}/qemu/{vm}/"
    t = post(
        path + "vncproxy",
        dict(websocket=1, **{"generate-password": 1}),
        dict(cookie, CSRFPreventionToken=auth["CSRFPreventionToken"]),
    )
    url = (
        f"wss://{host}:8006/api2/json/"
        + path
        + "vncwebsocket?"
        + urlencode({"port": t["port"], "vncticket": t["ticket"]})
    )
    async with connect(
        url,
        ssl=ctx,
        server_hostname=node,
        proxy=None,
        additional_headers=cookie,
        subprotocols=["binary"],
        close_timeout=1,
    ) as ws:
        stream = Stream(ws)
        c = await asyncvnc.Client.create(stream, stream, password=t["password"])
        await actions(c, req)
        img = Image.fromarray(await c.screenshot()).convert("RGB")
        if not img.getbbox() and not req.get("steps"):
            c.mouse.move(1, 1)
            await c.drain()
            await asyncio.sleep(0.8)
            img = Image.fromarray(await c.screenshot()).convert("RGB")
        if not img.getbbox():
            raise RuntimeError("Blank display")
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=75)
        print(
            json.dumps(
                {
                    "screenshot": {
                        "mimeType": "image/jpeg",
                        "width": img.width,
                        "height": img.height,
                        "data": base64.b64encode(buf.getvalue()).decode(),
                    }
                }
            )
        )


aliases = {
    "cmd": "Ctrl",
    "ctrl": "Ctrl",
    "control": "Ctrl",
    "command": "Ctrl",
    "meta": "Super",
    "super": "Super",
    "win": "Super",
    "shift": "Shift",
    "alt": "Alt",
    "option": "Alt",
    "enter": "Return",
    "esc": "Escape",
    "space": "space",
    "delete": "BackSpace",
    "forwarddelete": "Delete",
    "pageup": "Prior",
    "pagedown": "Next",
    "backspace": "BackSpace",
}


def key(k):
    k = k.strip().lower()
    name = aliases.get(k, k if len(k) == 1 else k.capitalize())
    if name not in asyncvnc.key_codes:
        raise ValueError("Unsupported key")
    return name


def typekeys(ch):
    if ch in "\r\n":
        return ["Return"]
    if ch == "\t":
        return ["Tab"]
    if not " " <= ch <= "~":
        raise ValueError("Use US keyboard text")
    shifted = '~!@#$%^&*()_+{}|:"<>?'
    if ch in shifted:
        return ["Shift", "`1234567890-=[]\\;',./"[shifted.index(ch)]]
    return ["Shift", ch.lower()] if ch.isupper() else [ch]


async def actions(c, req):
    steps = req.get("steps", [])
    w, h = c.video.width, c.video.height
    m, k = c.mouse, c.keyboard
    if req.get("width", w) != w or req.get("height", h) != h:
        raise ValueError("Display changed")
    for s in steps:
        a = s["action"]
        if a == "type":
            if not s["text"] or len(s["text"]) > 5000:
                raise ValueError("Split long text")
            for ch in s["text"]:
                typekeys(ch)
        if a == "key":
            list(map(key, s["keys"].split("+")))
        if a == "open":
            url = s["url"]
            parsed = urlparse(url)
            if (
                parsed.scheme not in ("https", "http")
                or not parsed.hostname
                or any(ord(ch) < 33 or ord(ch) > 126 for ch in url)
            ):
                raise ValueError("Expected web address")
        if a == "scroll":
            if not (s.get("deltaX") or s.get("deltaY")):
                raise ValueError("Scroll needs a delta")
            if "x" not in s and "y" not in s:
                s.update(x=w // 2, y=h // 2)
        if a in ("click", "move", "drag", "scroll"):
            if not (0 <= s["x"] < w and 0 <= s["y"] < h):
                raise ValueError("Outside screen")
            if a == "drag" and not (0 <= s["toX"] < w and 0 <= s["toY"] < h):
                raise ValueError("Outside screen")
        if not 1 <= s.get("clickCount", 1) <= 3:
            raise ValueError("Invalid click count")

    async def pause(delay):
        await c.drain()
        await asyncio.sleep(delay)

    for s in steps:
        a = s["action"]
        if a == "wait":
            await pause(min(10, max(0, s.get("seconds", 1))))
        elif a == "key":
            k.press(*map(key, s["keys"].split("+")))
        elif a in ("type", "open"):
            if a == "open":
                if req["computer"] == "windows":
                    k.press("Super", "r")
                else:
                    k.press("Alt", "F2")
                await pause(0.8)
            for ch in (s["url"] if a == "open" else s["text"]).replace("\r\n", "\n"):
                k.press(*typekeys(ch))
                await pause(0.008)
            if a == "open":
                k.press("Return")
                await pause(1.6)
        else:
            x, y = int(s["x"]), int(s["y"])
            m.move(x, y)
            with k.hold(*map(key, s.get("modifiers", []))):
                if a == "click":
                    for _ in range(s.get("clickCount", 1)):
                        m.click(
                            {"left": 0, "middle": 1, "right": 2}[
                                s.get("button", "left")
                            ]
                        )
                        await pause(0.07)
                if a == "drag":
                    with m.hold():
                        for i in range(1, 13):
                            m.move(
                                round(x + (s["toX"] - x) * i / 12),
                                round(y + (s["toY"] - y) * i / 12),
                            )
                            await pause(0.02)
                if a == "scroll":
                    for axis, button in [("deltaY", 3), ("deltaX", 5)]:
                        d = round(s.get(axis, 0))
                        for _ in range(min(100, abs(d))):
                            m.click(button + int(d > 0))
        await pause(0.15)
    if steps:
        await pause(0.35)


if __name__ == "__main__":
    try:
        asyncio.run(asyncio.wait_for(main(json.load(sys.stdin)), 60))
    except (ValueError, KeyError):
        sys.exit(2)
    except Exception:  # noqa: BLE001
        # WebSocket exceptions can include a short-lived ticket.
        sys.exit(1)
